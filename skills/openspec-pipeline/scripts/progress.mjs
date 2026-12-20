import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { databasePath, hash, refuse, Refusal } from './workspace.mjs';

const defaults = {enabled:true, intervalMinutes:10, notifyOnStageChange:true,
  notifyOnBlocked:true, notifyOnCompleted:true, skipUnchanged:true, target:'auto'};
const targets = ['auto','orca','claude','zcode','codex','local'];
export function settings(value) {
  // Plans saved before v3.1 do not opt into background messages.
  if (value === undefined) return {...defaults,enabled:false};
  if (!value || typeof value!=='object' || Array.isArray(value) ||
      Object.keys(value).some(k=>!Object.hasOwn(defaults,k) || typeof value[k]!==typeof defaults[k]))
    refuse('invalid-progress');
  const config = {...defaults,...value};
  if (!Number.isInteger(config.intervalMinutes) || config.intervalMinutes<1 ||
      config.intervalMinutes>200 || !targets.includes(config.target)) refuse('invalid-progress');
  return config;
}

const names = {plan:'生成规格',validate:'严格校验',specReview:'规格对账',specFix:'修复规格',
  work:'分批编码',test:'任务验收',regression:'全量回归',reviewA:'审查 A · 完整性',
  reviewB:'审查 B · 缺陷',fix:'修复代码',deliver:'交付检查',complete:'流程结束'};
const stops = {permission:'权限不足',interrupted:'调度进程已中断',timeout:'执行超时',
  'repair-limit':'达到修复上限','rate-limit':'触发限流','test-failed':'验收未通过',
  'main-changed':'主分支或工作区已变化',scope:'文件超出授权范围','worker-failed':'执行器未成功',
  'commit-failed':'提交失败',pause:'请求暂停',takeover:'人工接管'};
const groups = [['plan','validate','specReview','specFix'],['work','test','fix'],['regression'],
  ['reviewA','reviewB'],['deliver','complete']];
const group = s=>groups.findIndex(g=>g.includes(s.stage ?? 'work'));
const safe = (v,pattern)=>typeof v==='string' && pattern.test(v) ? v : '—';
const label = (map,key)=>Object.hasOwn(map,key) ? map[key] : '—';
const number = n=>Number.isSafeInteger(n) && n>=0 ? n : 0;
const fmt = n=>n.toLocaleString('en-US');

const deliveries={merged:'已合回主分支',manual:'已提交 · 待人工合回',review:'审查完成 · 未提交'};
function status(s) {
  if (s.state==='done') return Object.hasOwn(deliveries,s.delivery) ? deliveries[s.delivery] : '任务验收结束 · 未交付';
  if (s.state==='takeover') return '已接管';
  if (s.state!=='running') return '已暂停';
  return s.request ? '等待当前命令结束' : s.retryAt ? '等待限流重试' : '运行中';
}

export function card(s,history,now=Date.now()) {
  const total=number(s.total), done=s.completed.length;
  const elapsed=Math.max(0,Math.floor(((s.state==='running'?now:s.updated)??now)-(s.started??now)));
  const minutes=Math.floor(elapsed/60000);
  const stage=s.active?.phase ?? s.stage ?? 'work';
  const task=safe(s.active?.task,/^\d+(?:\.\d+)*$/);
  const lines=['### Pipeline · '+safe(s.change,/^[\w-]+$/),
    '**'+status(s)+'**　·　'+minutes+' 分 '+Math.floor(elapsed/1000)%60+' 秒　·　'+
    new Date(now).toISOString().slice(11,19)+' UTC',''];
  const ratio=total ? Math.min(1,done/total) : null;
  const bars=ratio===null ? '' : '█'.repeat(Math.floor(ratio*10))+'░'.repeat(10-Math.floor(ratio*10))+' ';
  lines.push('任务验收　'+bars+done+' / '+(total||'—')+(total?'（'+Math.floor(ratio*100)+'%）':''),'');
  if (s.stage) {
    const steps=['规格','实施','回归','双审','交付'];
    lines.push(steps.map((title,i)=>{
      if (s.state==='done' && i===4 && s.delivery!=='merged') return '○ '+title;
      if (i<group(s) || s.state==='done') return '✓ '+title;
      return (group(s)===i?'**'+title+'**':title);
    }).join(' → '),'');
  }
  if (s.state!=='done') lines.push('当前　'+label(names,stage)+(task==='—'?'':' · '+task)+
    (s.active?.recheck?'（复验）':''),'');
  if (s.retryAt && s.state==='running') lines.push('等待额度恢复 · '+new Date(s.retryAt).toISOString(),'');
  if (s.reason) lines.push('停止原因　'+(Object.hasOwn(stops,s.reason)?stops[s.reason]:safe(s.reason,/^[a-z-]+$/)),'');
  if (s.commit) lines.push('提交　'+safe(s.commit,/^[0-9a-f]{40,64}$/).slice(0,10),'');
  const sums=['input','output','cacheRead','cacheWrite'].map(key=>{
    const known=history.filter(a=>!a.recheck).map(a=>a.tokens?.[key]).filter(Number.isSafeInteger);
    return known.length ? fmt(known.reduce((n,v)=>n+number(v),0)) : '—';
  });
  lines.push('| 输入 | 输出 | 缓存读取 | 缓存写入 |','|---:|---:|---:|---:|','| '+sums.join(' | ')+' |',
    '', 'Token 仅计已结束调用的已知值。');
  return lines.join('\n');
}

// The clock and the visible state are separate: elapsed time alone is not a change.
export function decide(config,previous,s,now) {
  const signature=hash(JSON.stringify([s.state,s.stage,s.completed,s.active?.task,s.active?.phase,
    s.active?.recheck,s.codeRounds,s.specRounds,s.reason,s.request,s.retryAt,s.delivery]));
  const bucket=group(s);
  let kind;
  if (!config.enabled) return;
  if (s.state!=='running') {
    if (previous?.signature===signature) return;
    const blocked=s.state!=='done'||s.delivery==='manual';
    if (blocked ? !config.notifyOnBlocked : !config.notifyOnCompleted) return;
    kind=blocked?'blocked':'completed';
  } else if (!previous) kind='started';
  else if (previous.bucket!==bucket && config.notifyOnStageChange) kind='stage';
  else if (now-previous.at>=config.intervalMinutes*60000 &&
           (!config.skipUnchanged || signature!==previous.signature)) kind='summary';
  if (kind) return {kind,signature,bucket,at:now};
}

const invoke=promisify(execFile);
export function identity(env) {
  const id=env.ORCA_AGENT_SESSION_ID;
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id??'') ||
      !path.isAbsolute(env.ORCA_CLI_COMMAND??'')) return;
  return {id,cli:env.ORCA_CLI_COMMAND};
}

// Never derive an address from a plan, a last-active tab, or a worker reply.
export async function sendOrca(origin,markdown,run=invoke) {
  return queueOrca(origin,'[Pipeline 自动进度，仅展示以下卡片，无需执行命令或回复调度器]\n'+markdown,run);
}
export async function queueOrca(origin,message,run=invoke) {
  const address='orca_session_id:'+origin.id;
  const call=async args=>{
    const {stdout}=await run(origin.cli,['agent',...args,'--json'],
      {timeout:8000,windowsHide:true,maxBuffer:1024*1024,encoding:'utf8'});
    const result=JSON.parse(stdout);
    if (result.ok!==true) throw Error('orca-refused');
    return result.result;
  };
  const chat=await call(['show',address]);
  if (chat?.kind!=='chat'||chat.orcaSessionId!==origin.id) throw Error('unbound-chat');
  await call(['send',address,message]);
}

export function progress(db,config,history,initial,{env=process.env,send=sendOrca,detached=false,resume=false}={}) {
  if (!config.enabled) return;
  const origin=identity(env);
  const target=config.target==='auto' ? (origin?'orca':env.CLAUDECODE?'claude':'local') : config.target;
  const binding=target==='orca' && origin ? hash(origin.id) : '';
  db.exec('CREATE TABLE IF NOT EXISTS progress_events (seq INTEGER PRIMARY KEY, kind TEXT, at INTEGER, card TEXT, delivery TEXT);'+
    'CREATE TABLE IF NOT EXISTS progress_meta (id INTEGER PRIMARY KEY, binding TEXT, cursor INTEGER, interrupted INTEGER, notifyBlocked INTEGER)');
  db.prepare('INSERT OR IGNORE INTO progress_meta VALUES(1,?,0,0,?)')
    .run(resume?'':binding,Number(config.notifyOnBlocked));
  db.exec('UPDATE progress_meta SET interrupted=0 WHERE id=1');
  const bound=db.prepare('SELECT binding FROM progress_meta WHERE id=1').get().binding;
  const canSend=target==='orca' && binding && binding===bound;
  let previous,queue=Promise.resolve(),timer,warning;
  function emit(s,now=Date.now()) {
    try {
      const event=decide(config,previous,s,now);
      if (!event) return;
      const markdown=card(s,history(0),now);
      const returned=detached && event.kind==='started';
      const delivery=returned ? 'launch' : canSend ? 'queued' : target==='orca' ? 'unbound' : 'local';
      const seq=db.prepare('INSERT INTO progress_events(kind,at,card,delivery) VALUES(?,?,?,?)')
        .run(event.kind,now,markdown,delivery).lastInsertRowid;
      previous=event;
      if (returned) db.prepare('UPDATE progress_meta SET cursor=? WHERE id=1').run(seq);
      if (delivery==='queued') queue=queue.then(async()=>{
        if (!db.prepare("SELECT 1 FROM progress_events WHERE seq=? AND delivery='queued'").get(seq)) return;
        let result='failed';
        try { await send(origin,markdown); result='accepted'; } catch { warning='notification-failed'; }
        db.prepare('UPDATE progress_events SET delivery=? WHERE seq=?').run(result,seq);
      }).catch(()=>{warning='notification-failed';});
      return {seq,card:markdown,delivery};
    } catch { warning='progress-unavailable'; }
  }
  const start=emit(initial);
  return {target,intervalMinutes:config.intervalMinutes,start,emit,
    warning:target==='orca' && !canSend ? 'unbound' : warning,
    listen(read) {
      timer=setInterval(()=>{
        try {
          const s=read();
          if (s?.owner===initial.owner && s.state==='running') emit(s);
        } catch { warning='progress-unavailable'; }
      },Math.min(30000,config.intervalMinutes*60000));
      timer.unref();
    },
    async close(s) {
      clearInterval(timer);
      emit(s);
      await queue;
      return warning;
    }};
}

function interrupted(state) {
  if (state.state!=='running'||!Number.isInteger(state.pid)||state.pid<=0) return false;
  try { process.kill(state.pid,0); return false; } catch (e) { return e.code==='ESRCH'; }
}

export function consume(db,after) {
  // Scheduled polls share a cursor. Monitor reads all transitions after its own cursor.
  const poll=after===undefined;
  db.exec(poll?'BEGIN IMMEDIATE':'BEGIN');
  try {
    const s=JSON.parse(db.prepare('SELECT data FROM run WHERE id=1').get().data);
    const meta=db.prepare('SELECT cursor,interrupted,notifyBlocked FROM progress_meta WHERE id=1').get();
    if (!meta) refuse('progress-disabled');
    const last=poll?meta.cursor:after;
    const rows=db.prepare('SELECT seq,kind,card,delivery FROM progress_events WHERE seq>? ORDER BY seq').all(last);
    const next=rows.at(-1)?.seq ?? last;
    // Do not replay a launch receipt or a direct send (even if its receipt was lost).
    const events=rows.filter(r=>r.delivery==='local'||r.delivery==='unbound')
      .map(({seq,kind,card})=>({seq,kind,card}));
    const dead=interrupted(s);
    if (dead && meta.notifyBlocked && !meta.interrupted) {
      const history=db.prepare('SELECT data FROM attempts ORDER BY seq').all().map(r=>JSON.parse(r.data));
      events.push({kind:'blocked',seq:next,card:card({...s,state:'paused',reason:'interrupted'},history)});
    }
    if (poll && (last!==next || (dead && !meta.interrupted)))
      db.prepare('UPDATE progress_meta SET cursor=?,interrupted=? WHERE id=1').run(next,Number(dead));
    db.exec('COMMIT');
    const stop=dead||s.state!=='running';
    // When the terminal notification is muted, do not present a stale running card as current.
    const latest=events.slice(-1);
    if (poll && stop && !['completed','blocked'].includes(latest[0]?.kind)) latest.length=0;
    return {events:poll?latest:events,cursor:next,stop};
  } catch (err) { db.exec('ROLLBACK'); throw err; }
}

async function main(verb,root,cursor,...extra) {
  if (!['card','poll','watch','events'].includes(verb)||extra.length||
      (cursor!==undefined && (verb!=='watch'||!/^\d+$/.test(cursor)))) refuse('usage');
  if (root) process.chdir(root);
  const file=databasePath();
  if (!fs.statSync(file,{throwIfNoEntry:false})?.isFile()) refuse('no-run');
  const db=new DatabaseSync(file,{readOnly:verb!=='poll'});
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF');
    if (verb==='card') {
      db.exec('BEGIN');
      const row=db.prepare('SELECT data FROM run WHERE id=1').get();
      if (!row) refuse('no-run');
      const s=JSON.parse(row.data);
      if (interrupted(s)) Object.assign(s,{state:'paused',reason:'interrupted'});
      const history=db.prepare('SELECT data FROM attempts ORDER BY seq').all().map(r=>JSON.parse(r.data));
      console.log(card(s,history));
      return;
    }
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='progress_events'").get())
      refuse('progress-disabled');
    if (verb==='events') {
      console.log(JSON.stringify(db.prepare('SELECT seq,kind,at,delivery FROM progress_events ORDER BY seq').all()));
      return;
    }
    if (verb==='poll') { console.log(JSON.stringify(consume(db))); return; }
    let last=Number(cursor??0);
    while (true) {
      const batch=consume(db,last);
      for (const event of batch.events) console.log(JSON.stringify(event));
      if (batch.stop) break;
      last=batch.cursor;
      await delay(2000);
    }
  } finally { db.close(); }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) &&
    import.meta.url===pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try { await main(...process.argv.slice(2)); }
  catch (err) {
    console.error(err instanceof Refusal ? err.message : 'progress-unavailable');
    process.exitCode=1;
  }
}
