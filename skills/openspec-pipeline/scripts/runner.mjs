import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { databasePath, hash, validate, validateChecklist, snapshot, checkScope, checked, Refusal, refuse } from './workspace.mjs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

import { command, decoder, diagnostic, fields, resolveEntry, usage, successful } from './executor.mjs';
import { prepare, checkPaths, saveReport, reportPath } from './delivery.mjs';
import { initialize, step } from './pipeline.mjs';
import { resetAt } from './quota.mjs';
import { progress, settings } from './progress.mjs';

async function execute([file,...args], id, nonce, launch, timeoutMs, executor, input) {
  const cwd = process.cwd();
  const env = {...process.env};
  for (const key of Object.keys(env)) if (/^(ORCA_|PIPELINE_)/i.test(key)) delete env[key];
  Object.assign(env,{PIPELINE_TASK:id,PIPELINE_NONCE:nonce,PIPELINE_RUNNING:'1'});
  const child = launch(() => spawn(file,args,{cwd,env,windowsHide:true,stdio:[input!==undefined?'pipe':'ignore','pipe','pipe']}));
  if (!child) return {reason:'requested'};
  const output = decoder(executor);
  let reason;
  function stop(why) {
    reason ??= why;
    // A descendant can inherit a pipe. Never treat the resulting close as success.
    child.stdout.destroy();
    child.stderr.destroy();
    child.kill('SIGKILL');
  }
  if (input!==undefined) {
    child.stdin.on('error',()=>{ reason ??= 'stdin-error'; });
    child.stdin.end(input);
  }
  child.stdout.setEncoding('utf8').on('data', data => {
    if (!output.push(data)) stop('output-limit');
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', data => {
    if (executor) stderr = (stderr + data).slice(-8192);
  });
  const timer = setTimeout(()=>stop('timeout'),timeoutMs);
  const closed = new Promise(resolve => {
    child.on('error',()=>{ reason ??= 'spawn-error'; });
    child.on('close',(code,signal)=>resolve({code,signal}));
  });
  const exit = await closed;
  clearTimeout(timer);
  return {...exit,reason,...output.finish(),diagnostic:diagnostic(stderr)};
}

function openStore() {
  const file = databasePath();
  // Even a status query must not create a SQLite store in a desktop worktree.
  if (!fs.existsSync(file) && fs.globSync('openspec/changes/*/workflow-state.json').length)
    refuse('workflow-worktree');
  const db = new DatabaseSync(file);
  let listener;
  db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS run (id INTEGER PRIMARY KEY, data TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS attempts (seq INTEGER PRIMARY KEY, data TEXT)');
  const read = () => JSON.parse(db.prepare('SELECT data FROM run WHERE id=1').get()?.data ?? 'null');
  const history = since => db.prepare('SELECT data FROM attempts WHERE seq > ? ORDER BY seq')
    .all(since).map(row=>JSON.parse(row.data));
  function finish(active,reason) {
    const entry = {...active,reason,ended:Date.now()};
    db.prepare('INSERT INTO attempts VALUES (?,?)').run(active.seq,JSON.stringify(entry));
  }
  function update(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const next = fn(read());
      db.prepare('INSERT OR REPLACE INTO run VALUES (1,?)').run(JSON.stringify(next));
      // A monitor must never see a terminal state before its last card is visible.
      listener?.(next);
      db.exec('COMMIT');
      return next;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {read,update,finish,history,db,subscribe(fn){ listener=fn; }};
}

function report(store, option, value) {
  if (option !== undefined && (option !== '--since' || !/^\d+$/.test(value))) refuse('usage');
  const since = Number(value ?? 0);
  if (!Number.isSafeInteger(since)) refuse('usage');
  const attempts = store.history(since);
  const tokens = {}, missing = {};
  for (const key of Object.keys(fields)) {
    tokens[key] = 0;
    missing[key] = 0;
    for (const item of attempts) {
      const count = item.tokens?.[key];
      if (count == null) missing[key]++;
      else tokens[key] += count;
    }
  }
  return {attempts,tokens,missing,cursor:attempts.at(-1)?.seq ?? since};
}

function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid,0); return true; }
  catch (err) { return err.code !== 'ESRCH'; }
}

function observe(state) {
  if (state?.state === 'running' && !alive(state.pid)) {
    return {...state,state:'paused',reason:'interrupted',checkRequired:true};
  }
  return state;
}

async function workTask(plan, task, track, attempt, prompt, readOnly, receive) {
  const {argv,input} = command(plan,task,prompt,readOnly);
  const work = await execute(argv,task.id,randomUUID(),track(prompt ? task.id : 'work'),plan.timeoutMs,plan.executor,input);
  attempt.tools = work.tools;
  attempt.format = plan.executor.kind==='codex' ? 'stream-json' : plan.executor.format ?? 'json';
  attempt.workExit = work.code;
  attempt.tokens = usage(plan.executor.kind,work.result?.usage);
  const models=Object.keys(work.result?.modelUsage ?? {});
  const model=work.result?.model ?? work.result?.projection?.model ?? (models.length===1 ? models[0] : undefined);
  if (typeof model==='string' && /^[\w./:-]{1,100}$/.test(model)) attempt.model=model;
  track.record(attempt);
  if (work.reason || work.failure) return work.reason || work.failure;
  if (['permission','cancelled'].includes(work.diagnostic)) return work.diagnostic;
  if (work.result?.cancelled) return 'cancelled';
  if (work.result?.permission_denials?.length || work.result?.permission_required) return 'permission';
  const reset=!work.signal && resetAt(work.result);
  if (work.result?.status === 429 || reset || work.result?.error==='rate_limit') {
    if(reset && (plan.pipeline || reset-Date.now()<=60000)) attempt.retryAt=reset;
    return 'rate-limit';
  }
  if (work.code !== 0) return work.diagnostic ?? 'abnormal-exit';
  if (!work.result) return work.diagnostic ?? 'missing-result';
  if (!successful(plan.executor,work.result)) return 'worker-failed';
  if (plan.executor.kind==='codex' && !readOnly && work.result.response.trim()!=='EDITED') return 'worker-failed';
  receive?.(plan.executor.kind==='claude' ? work.result.result : work.result.response);
}

async function verify(plan, task, requested, track, before, attempt) {
  if (!attempt.recheck) {
    const failure = await workTask(plan,task,track,attempt);
    if (failure) return failure;
  }
  const after = snapshot(plan);
  const violation = checkScope(before,after,task);
  if (violation) return violation;
  if (requested()) return 'requested';
  const nonce = randomUUID();
  const test = await execute(task.test,task.id,nonce,track('test'),plan.timeoutMs);
  attempt.testExit = test.code;
  if (test.reason) return test.reason;
  attempt.testBaseline = after.digest;
  if (plan.pipeline && [0,1].includes(test.code) && test.result?.nonce===nonce &&
      Array.isArray(test.result.passed) && Array.isArray(test.result.failed) && test.result.failed.length &&
      test.result.failed.every(name=>task.expect.includes(name) && !test.result.passed.includes(name))) {
    attempt.findings=test.result.failed.map(name=>'任务 '+task.id+' 测试失败 '+name);
    return 'repair-task';
  }
  if (test.code !== 0 || test.result?.nonce !== nonce ||
      !Array.isArray(test.result.failed) || test.result.failed.length ||
      !Array.isArray(test.result.passed) ||
      !task.expect.every(name => test.result.passed.includes(name))) return 'test-failed';
  attempt.verified = task.expect;
}

async function main(verb, file, flag, ...extra) {
  if (process.env.PIPELINE_RUNNING) refuse('nested');
  if (verb==='launch' && file && (!flag || flag==='--detach') && !extra.length) {
    const absolute=path.resolve(file);
    const plan=JSON.parse(fs.readFileSync(absolute,'utf8'));
    validate(plan);
    settings(plan.progress);
    resolveEntry(plan.executor);
    const root=prepare(plan);
    if (flag==='--detach') {
      const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'start',absolute],
        {cwd:root,windowsHide:true,detached:true,stdio:['ignore','ignore','ignore','ipc']});
      const ready=await new Promise((yes,no)=>{
        child.once('message',yes);
        child.once('error',no);
        child.once('exit',()=>yes({error:'launch-failed'}));
      });
      child.unref();
      if (ready.error) refuse(ready.error);
      return {state:'launched',root,pid:child.pid,progress:ready.progress};
    }
    process.chdir(root);
    return main('start',absolute);
  }
  const allowed = (verb === 'start' && file && !flag) ||
    (verb === 'resume' && file && (!flag || flag === '--checked')) ||
    (['status','pause','takeover'].includes(verb) && !file) ||
    (verb === 'report' && (!file || file === '--since'));
  if (!allowed || extra.length) refuse('usage');
  const store = openStore();
  if (verb === 'status') return observe(store.read()) ?? {state:'empty'};
  if (verb === 'report') return report(store,file,flag);
  if (['pause','takeover'].includes(verb)) {
    return store.update(current => {
      current = observe(current);
      if (!current || current.state === 'done') refuse('inactive');
      if (current.state === 'running') {
        if (current.request !== 'takeover') current.request = verb;
      } else if (verb === 'takeover') current.state = verb;
      return current;
    });
  }
  let plan;
  try { plan = JSON.parse(fs.readFileSync(file,'utf8')); }
  catch { refuse('invalid-plan'); }
  validate(plan);
  const config=settings(plan.progress);
  const digest = hash(JSON.stringify(plan));
  plan.executor.command = resolveEntry(plan.executor);
  let before = snapshot(plan);
  const owner = randomUUID();
  let notifier, info;
  let state = store.update(old => {
    old = observe(old);
    if (old?.state === 'running') refuse('busy');
    if (verb === 'start' && old) refuse('exists');
    if (verb === 'resume' && (!old || old.state === 'done')) refuse('not-paused');
    if (old && old.digest !== digest) refuse('plan-changed');
    const changed = old && old.workspace !== before.digest;
    if ((old?.state === 'takeover' || old?.checkRequired || changed) && flag !== '--checked') refuse('check-required');
    if (alive(old?.active?.childPid)) refuse('worker-alive');
    const flow=initialize(plan,before,old,changed);
    if (!plan.pipeline || flow.stage==='work') validateChecklist(plan,before,old);
    if (old?.active) store.finish(old.active,'interrupted');
    const reset=!old?.prepared && (changed || (plan.pipeline && old?.active));
    const pending=plan.tasks[old?.completed.length]?.id;
    const needsTest=plan.pipeline && old?.stage==='work' && pending &&
      (old?.active?.task===pending || old?.attempted===pending) && checked(before.text,pending);
    const recheckThrough = Math.max(old?.recheckThrough ?? 0,reset ? old.completed.length : 0,
      needsTest ? old.completed.length+1 : 0);
    const initial={state:'running',owner,pid:process.pid,digest,workspace:before.digest,recheckThrough,
      change:plan.change,branch:plan.branch,baseSha:plan.baseSha,
      total:plan.tasks.length,tasks:plan.tasks.map(t=>t.id),engine:plan.executor.kind,
      started:old?.started ?? Date.now(),completed:reset ? [] : old?.completed ?? [],seq:old?.seq ?? 0,...flow};
    // Bind the sender and persist its first event in the same transaction as the run.
    if (config.enabled) {
      try {
        notifier=progress(store.db,config,store.history,initial,
          {detached:process.connected===true,resume:verb==='resume'});
        info={target:notifier.target,intervalMinutes:config.intervalMinutes,warning:notifier.warning,...notifier.start};
      } catch { info={warning:'progress-unavailable'}; }
    }
    return initial;
  });
  const owned = fn => store.update(current => {
    if (current.owner !== owner) refuse('lost-owner');
    return fn(current);
  });
  if (notifier) {
    store.subscribe(notifier.emit);
    notifier.listen(store.read);
  }
  if (process.connected) process.send({ready:true,progress:info},()=>process.disconnect());
  const requested = () => store.read().request;
  let retry = false;
  while (state.state === 'running') {
    const phase=plan.pipeline && state.stage!=='work' ? state.stage : null;
    const task = phase ? {id:phase} : plan.tasks[state.completed.length];
    const counter=phase==='fix' ? 'codeRounds' : phase==='specFix' ? 'specRounds' : null;
    if (counter && state[counter]>=2) {
      state=owned(current=>({...current,state:'paused',reason:'repair-limit',checkRequired:true}));
      break;
    }
    const started = Date.now();
    const recheck = !phase && state.completed.length < state.recheckThrough;
    const attempt = {task:task.id,executor:plan.executor.kind,started,retry,recheck};
    if (recheck) attempt.tokens = {input:0,cacheRead:0,cacheWrite:0,output:0};
    // A control request and a new spawn must be ordered by the same transaction.
    const track = phase => launch => {
      let child;
      owned(current => {
        if (current.request) return current;
        child = launch();
        Object.assign(current.active,{phase,childPid:child.pid,
          [phase+'Pid']:child.pid,[phase+'Started']:Date.now()});
        return current;
      });
      return child;
    };
    track.record = details => owned(current => {
      Object.assign(current.active,details);
      return current;
    });
    state=owned(current => {
      delete current.retryAt;
      if (counter && !current.request && !retry) current[counter]++;
      current.active = {...attempt,seq:++current.seq};
      return current;
    });
    let reason;
    let after, transition;
    try {
      if (plan.pipeline && snapshot(plan).digest!==before.digest) refuse('workspace-changed');
      reason=requested();
      if (!reason && phase) {
        transition=await step({plan,state,before,attempt,history:()=>store.history(0),
          staged:prepared=>owned(current=>({...current,prepared,workspace:prepared.digest})),
          async worker(prompt,readOnly) {
            let reply;
            const error=await workTask(plan,task,track,attempt,prompt,readOnly,value=>reply=value);
            if (error) refuse(error);
            return reply;
          },
          async run(args) {
            const nonce=randomUUID();
            return {...await execute(args,phase,nonce,track(phase),plan.timeoutMs),nonce};
          }});
      } else if (!reason) reason=await verify(plan,task,requested,track,before,attempt);
      after = transition?.stage==='complete' ? before : snapshot(plan);
      if (plan.pipeline && transition?.stage!=='complete') checkPaths(plan,after);
      if (phase && !reason && !['plan','specFix','fix','deliver'].includes(phase) && before.digest!==after.digest)
        refuse('workspace-changed');
      if (attempt.testBaseline && attempt.testBaseline !== after.digest) {
        reason = 'test-scope';
        delete attempt.verified;
      }
      if (reason==='repair-task') {
        transition={stage:'fix',findings:attempt.findings,fixTask:task.id};
        reason=undefined;
      }
    } catch (err) {
      reason = err instanceof Refusal ? err.message : 'inspection-failed';
      if (reason==='inspection-failed') attempt.fault={code:err.code ?? err.status,
        location:err.stack?.match(/[a-z]+\.mjs:\d+:\d+/)?.[0]};
      if (plan.pipeline) {
        try { after=snapshot(plan); } catch { /* Require inspection on resume. */ }
      }
    }
    const unchanged = after?.digest === before.digest;
    const canRetry = reason === 'rate-limit' && unchanged && !retry &&
      Number.isSafeInteger(attempt.retryAt) && (plan.pipeline || attempt.retryAt < started + plan.timeoutMs);
    state = owned(current => {
      current.workspace = current.prepared?.digest ?? (plan.pipeline && reason ? before.digest : after?.digest);
      if (plan.pipeline) current.attempted=reason && !phase ? task.id : undefined;
      current.checkRequired = Boolean(reason && !['test-failed','requested','pause'].includes(reason));
      const outcome = reason === 'requested' ? current.request : reason;
      store.finish({...current.active,...attempt},outcome || (attempt.findings?.length?'blocked':'passed'));
      delete current.active;
      if (!reason && transition) Object.assign(current,transition);
      else if (!reason) {
        current.completed.push(task.id);
        if (plan.pipeline && current.completed.length===plan.tasks.length) current.stage='regression';
      }
      if (plan.pipeline ? current.stage==='complete' : current.completed.length === plan.tasks.length) {
        current.state = 'done';
      } else if (current.request || (reason && !canRetry)) {
        current.state = current.request === 'takeover' ? 'takeover' : 'paused';
        current.reason = outcome || current.request;
      } else if (canRetry) {
        current.retryAt = attempt.retryAt;
      }
      delete current.request;
      current.updated=Date.now();
      return current;
    });
    before = after;
    retry = Boolean(state.retryAt);
    if (retry) {
      while (!requested() && Date.now() < state.retryAt)
        await delay(Math.min(2000,state.retryAt-Date.now()));
      let stable = false;
      try { stable = snapshot(plan).digest === before.digest; }
      catch { /* A missing or changed worktree requires inspection. */ }
      if (requested() || !stable || (!plan.pipeline && Date.now() >= started+plan.timeoutMs)) {
        state = owned(current => {
          current.state = current.request === 'takeover' ? 'takeover' : 'paused';
          current.reason = current.request || (stable ? 'rate-limit' : 'workspace-changed');
          delete current.retryAt;
          delete current.request;
          return current;
        });
      }
    }
  }
  if (plan.pipeline) {
    state=owned(current=>({...current,report:reportPath(),updated:Date.now()}));
    saveReport(state,store.history(0));
  }
  if (notifier) {
    const warning=await notifier.close(state);
    if (warning) state.progressWarning=warning;
  } else if (info?.warning) state.progressWarning=info.warning;
  return state;
}

try {
  const result = await main(...process.argv.slice(2));
  console.log(JSON.stringify(result));
  if (['paused','takeover'].includes(result.state)) process.exitCode = 2;
} catch (error) {
  const result={error:error instanceof Refusal ? error.message : 'invalid'};
  if (process.connected) process.send(result,()=>process.disconnect());
  console.log(JSON.stringify(result));
  process.exitCode = 1;
}
