import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const runner = fileURLToPath(new URL('../../skills/openspec-pipeline/scripts/runner.mjs', import.meta.url));
const tasks = 'openspec/changes/sample/tasks.md';

function fixture(t, behavior = '', check = '', kind = 'claude') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline test '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const cwd = path.join(root, 'work');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  git('clone', '--quiet', '--bare', '--local', '--no-hardlinks', process.cwd(), root + '/repo');
  git('-C', root + '/repo', 'worktree', 'add', '-q', '-b', 'trial', cwd, 'HEAD');
  fs.mkdirSync(path.dirname(path.join(cwd, tasks)), { recursive: true });
  fs.writeFileSync(path.join(cwd, tasks), '- [ ] 1.1 first\n- [ ] 1.2 second\n');
  const log = root + '/calls';
  const script = (name, body) => {
    const file = root + '/' + name + '.mjs';
    fs.writeFileSync(file, `
      import fs from 'node:fs';
      import assert from 'node:assert/strict';
      const id = process.env.PIPELINE_TASK;
      const log = ${JSON.stringify(log)};
      const emit = obj => console.log(JSON.stringify(obj));
      fs.appendFileSync(log, '${name} ' + id + '\\n');
      ${body}`);
    return [process.execPath, file];
  };
  const command = script('work', `
    const file = '${tasks}';
    const success = {type:'result',subtype:'success',is_error:false,
      usage:{input_tokens:12,cache_read_input_tokens:5,cache_creation_input_tokens:3,output_tokens:2}};
    ${behavior}
    fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('[ ] '+id,'[x] '+id));
    emit(success);`);
  const verify = script('test', `
    const receipt = {nonce:process.env.PIPELINE_NONCE, passed:['suite#'+id], failed:[]};
    ${check}
    emit(receipt);`);
  const plan = {change:'sample', branch:'trial', baseSha:git('-C',cwd,'rev-parse','HEAD'),
    executor:{kind,command}, timeoutMs:5000,
    tasks:['1.1','1.2'].map(id => ({id, files:['src/'+id], test:verify, expect:['suite#'+id]}))};
  const file = root + '/plan.json';
  const save = () => fs.writeFileSync(file, JSON.stringify(plan));
  save();
  const args = (verb,...extra) => [runner,verb,...(['start','resume'].includes(verb)?[file]:[]),...extra];
  const run = (...params) => {
    const r = spawnSync(process.execPath,args(...params),{cwd,encoding:'utf8',timeout:15000});
    assert.ok(r.stdout, r.stderr || String(r.error));
    const out = JSON.parse(r.stdout);
    assert.equal(r.status, out.error ? 1 : out.state === 'paused' || out.state === 'takeover' ? 2 : 0);
    return out;
  };
  return {run, plan, save, cwd, args, log, calls:()=>fs.readFileSync(log,'utf8').trim().split('\n')};
}

test('serial execution waits for each test and persists acceptance', t => {
  const f = fixture(t, `
    assert.ok(process.argv.includes('--disallowedTools') && process.argv.includes('Agent'));
    assert.ok(process.argv.includes('-p') && process.argv.includes('json'));`);
  assert.equal(f.run('start').state,'done');
  assert.deepEqual(f.run('status').completed,['1.1','1.2']);
  assert.deepEqual(f.calls(), ['work 1.1','test 1.1','work 1.2','test 1.2']);
});

test('failed test pauses, cannot start over, resume only repeats unverified task', t => {
  const f = fixture(t,'',`
    if (id === '1.2' && !fs.existsSync(log+'.red')) {
      fs.writeFileSync(log+'.red','');
      receipt.failed.push('other');
    }`);
  assert.equal(f.run('start').reason,'test-failed');
  assert.deepEqual(f.run('status').completed,['1.1']);
  assert.equal(f.run('start').error,'exists');
  assert.equal(f.run('resume').state,'done');
  assert.deepEqual(f.calls(),['work 1.1','test 1.1','work 1.2','test 1.2','work 1.2','test 1.2']);
});

async function hold(t) {
  const f = fixture(t,`
    const until = Date.now()+4000;
    while (!fs.existsSync(log+'.go') && Date.now()<until)
      await new Promise(resolve=>setTimeout(resolve,30));`);
  const child = spawn(process.execPath,f.args('start'),{cwd:f.cwd,stdio:'ignore'});
  const closed = new Promise(resolve=>child.on('close',resolve));
  const release = () => fs.writeFileSync(f.log+'.go','');
  try {
    for(let n=0;n<150 && !fs.existsSync(f.log);n++) await delay(30);
    assert.ok(fs.existsSync(f.log));
    return {...f,child,closed,release};
  } catch (err) { child.kill(); await closed; throw err; }
}

test('exclusive writer drains on pause, takeover requires human clearance', async t => {
  const f = await hold(t);
  try {
    assert.equal(f.run('start').error,'busy');
    assert.equal(f.run('resume','--checked').error,'busy');
    assert.equal(f.run('pause').request,'pause');
    assert.equal(f.run('takeover').request,'takeover');
  } finally { f.release(); await f.closed; }
  assert.equal(f.run('status').state,'takeover');
  assert.equal(f.run('resume').error,'check-required');
  assert.deepEqual(f.calls(),['work 1.1']);
  assert.equal(f.run('resume','--checked').state,'done');
});

test('orphaned worker blocks restart even with explicit clearance', async t => {
  const f = await hold(t);
  f.child.kill();
  await f.closed;
  const status = f.run('status');
  try {
    assert.equal(status.reason,'interrupted');
    assert.ok(status.active.childPid);
    // Windows can end the child with its parent's job object.
    try {
      process.kill(status.active.childPid,0);
      assert.equal(f.run('resume','--checked').error,'worker-alive');
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
      assert.equal(f.run('resume').error,'check-required');
    }
  } finally { f.release(); await delay(300); }
  assert.equal(f.run('resume').error,'check-required');
  assert.equal(f.run('resume','--checked').state,'done');
});

test('scope guard binds branch, base, task checklist, and dirty file contents', t => {
  const f = fixture(t,`fs.appendFileSync('README.md','more');`);
  fs.appendFileSync(path.join(f.cwd,'README.md'),'existing');
  const base = f.plan.baseSha;
  f.plan.baseSha='0'.repeat(40); f.save();
  assert.equal(f.run('start').error,'workspace-mismatch');
  f.plan.baseSha=base; f.plan.branch='other'; f.save();
  assert.equal(f.run('start').error,'workspace-mismatch');
  f.plan.branch='trial'; f.save();
  assert.equal(f.run('start').reason,'scope');
  f.plan.tasks[0].files.push('README.md'); f.save();
  assert.equal(f.run('resume','--checked').error,'plan-changed');
  assert.deepEqual(f.calls(),['work 1.1']);
});

for (const [name,work,check,reason] of [
  ['model error','success.is_error=true;', '', 'worker-failed'],
  ['receipt only',"success.subtype='started';", '', 'worker-failed'],
  ['no checkbox','emit(success);process.exit(0);', '', 'checklist'],
  ['stale receipt','',"receipt.nonce='old';",'test-failed'],
  ['missing method','',"receipt.passed=['other'];",'test-failed'],
  ['test changed files','',"fs.writeFileSync('stray','x');",'test-scope'],
  ['nonzero test','',"process.exitCode=2;",'test-failed'],
]) test('acceptance rejects '+name,t=>{
  const f=fixture(t,work,check);
  const out=f.run('start');
  assert.equal(out.reason,reason);
  assert.deepEqual(out.completed,[]);
});

for(const [name,body,reason] of [
  ['silent timeout','await new Promise(resolve=>setTimeout(resolve,4000));','timeout'],
  ['lost result','process.exit(0);','missing-result'],
  ['unexpected exit','emit(success);process.exitCode=7;process.exit(7);','abnormal-exit'],
  ['invalid result',"console.log('broken');process.exit(0);",'missing-result'],
]) test('process failure '+name+' requires inspection',t=>{
  const f=fixture(t,body);
  f.plan.timeoutMs=600; f.save();
  assert.equal(f.run('start').reason,reason);
  assert.equal(f.run('resume').error,'check-required');
  assert.deepEqual(f.calls(),['work 1.1']);
});

const limited = `
  if (!fs.existsSync(log+'.retried')) {
    fs.writeFileSync(log+'.retried','');
    emit({status:429,retryAfterMs:200,usage:{output_tokens:1}});
    process.exitCode=1;
  }`;
test('429 waits once within budget, never repeats completed work', t=>{
  const f=fixture(t, `if (id==='1.2') { ${limited}
    if(process.exitCode) process.exit(1); }`);
  assert.equal(f.run('start').state,'done');
  assert.deepEqual(f.calls(),['work 1.1','test 1.1','work 1.2','work 1.2','test 1.2']);
});

for(const [name,extra,count] of [['unknown','',1],['over budget',',retryAfterMs:999999',1],['repeated',',retryAfterMs:20',2]])
  test('429 pauses when '+name,t=>{
    const f=fixture(t,`emit({status:429${extra}});process.exit(1);`);
    assert.equal(f.run('start').reason,'rate-limit');
    assert.equal(f.calls().length,count);
  });

test('incremental report counts each closed attempt once including throttling',t=>{
  const f=fixture(t,`${limited} if(process.exitCode) process.exit(1);`);
  assert.equal(f.run('start').state,'done');
  const report=f.run('report');
  assert.equal(report.cursor,3);
  assert.deepEqual(report.tokens,{input:24,cacheRead:10,cacheWrite:6,output:5});
  assert.deepEqual(report.missing,{input:1,cacheRead:1,cacheWrite:1,output:0});
  assert.deepEqual(report.attempts.map(a=>a.reason),['rate-limit','passed','passed']);
  assert.ok(report.attempts[1].ended>=report.attempts[0].retryAt);
  assert.deepEqual(report.attempts[1].verified,['suite#1.1']);
  assert.deepEqual(f.run('report','--since','2').tokens,{input:12,cacheRead:5,cacheWrite:3,output:2});
  assert.deepEqual(f.run('report','--since','3').attempts,[]);
});

test('zcode foreground disables background dispatch and nested CLI',t=>{
  const f=fixture(t,`
    const args=process.argv.slice(2);
    for(const [opt,value] of [['--mode','guarded'],['--cwd',process.cwd()],
         ['--agent-always-background','off'],['--disallowed-tools','Agent']])
      assert.equal(args[args.indexOf(opt)+1],value);
    assert.ok(args.includes('--json'));
    const {spawnSync}=await import('node:child_process');
    const nested=spawnSync(process.execPath,[${JSON.stringify(runner)},'pause'],{encoding:'utf8'});
    assert.equal(JSON.parse(nested.stdout).error,'nested');
    Object.assign(success,{success:true});
    delete success.type; delete success.subtype; delete success.is_error;`,'','zcode');
  f.plan.executor.channel='idle'; f.save();
  assert.equal(f.run('start').error,'invalid-plan');
  f.plan.executor.channel='normal'; f.save();
  assert.equal(f.run('start').state,'done');
});

test('post-pause edits trigger revalidation without reassigning completed work',t=>{
  const f=fixture(t,'',`
    if(id==='1.2' && !fs.existsSync(log+'.fixed')) receipt.failed.push('broken');`);
  assert.equal(f.run('start').reason,'test-failed');
  fs.writeFileSync(f.log+'.fixed','');
  fs.appendFileSync(path.join(f.cwd,'README.md'),'manual');
  assert.equal(f.run('resume').error,'check-required');
  assert.equal(f.run('resume','--checked').state,'done');
  assert.deepEqual(f.calls(),['work 1.1','test 1.1','work 1.2','test 1.2','test 1.1','work 1.2','test 1.2']);
});

test('invalid task or prechecked work never starts an executor',t=>{
  const f=fixture(t);
  f.plan.tasks[1].id='1.3'; f.save();
  assert.equal(f.run('start').error,'invalid-checklist');
  f.plan.tasks[1].id='1.2'; f.save();
  fs.writeFileSync(path.join(f.cwd,tasks),'- [x] 1.1 first\n- [ ] 1.2 second\n');
  assert.equal(f.run('start').error,'invalid-checklist');
  assert.equal(fs.existsSync(f.log),false);
});

test('cancellation takes precedence over 429 and never retries',t=>{
  const f=fixture(t,"emit({status:429,retryAfterMs:10,cancelled:true});process.exit(1);");
  assert.equal(f.run('start').reason,'cancelled');
  assert.deepEqual(f.calls(),['work 1.1']);
});

test('pause during verification keeps the accepted checkpoint',async t=>{
  const f=fixture(t,'',`
    const until = Date.now()+4000;
    while (!fs.existsSync(log+'.go') && Date.now()<until)
      await new Promise(resolve=>setTimeout(resolve,30));`);
  const child=spawn(process.execPath,f.args('start'),{cwd:f.cwd,stdio:'ignore'});
  const closed=new Promise(resolve=>child.on('close',resolve));
  try {
    for(let n=0;n<150 && (!fs.existsSync(f.log)||f.calls().length<2);n++) await delay(30);
    assert.equal(f.run('pause').request,'pause');
  } finally { fs.writeFileSync(f.log+'.go',''); await closed; }
  const state=f.run('status');
  assert.equal(state.state,'paused');
  assert.deepEqual(state.completed,['1.1']);
  assert.equal(f.run('resume').state,'done');
  assert.deepEqual(f.calls(),['work 1.1','test 1.1','work 1.2','test 1.2']);
});

test('unsupported flags cannot start work; main checkout is rejected',t=>{
  const f=fixture(t);
  assert.equal(f.run('start','--dry-run').error,'usage');
  assert.equal(fs.existsSync(f.log),false);
  const primary=path.join(f.cwd,'../primary');
  execFileSync('git',['clone','--quiet','--no-hardlinks',process.cwd(),primary]);
  const result=spawnSync(process.execPath,[runner,'status'],{cwd:primary,encoding:'utf8'});
  assert.equal(JSON.parse(result.stdout).error,'linked-worktree-required');
  assert.equal(fs.existsSync(path.join(primary,'.git','pipeline.sqlite')),false);
});

test('status identifies change and preserves both process receipts without raw output',t=>{
  const f=fixture(t,"success.result='PRIVATE_TEXT';console.error('PRIVATE_LOG');");
  f.run('start');
  const status=f.run('status');
  assert.equal(status.change,'sample');
  assert.equal(status.branch,'trial');
  const report=f.run('report');
  assert.ok(report.attempts[0].workPid>0);
  assert.ok(report.attempts[0].testPid>0);
  assert.doesNotMatch(JSON.stringify({status,report}),/PRIVATE_/);
});

test('native ZCode JSON accepts idle turn and records provider counters',t=>{
  const f=fixture(t,`
    assert.ok(process.argv.includes('--json'));
    assert.ok(process.argv.includes('Task') && process.argv.includes('--workflow-mode'));
    for(const key of Object.keys(success)) delete success[key];
    Object.assign(success,{response:'EDITED',projection:{status:'idle',turnCount:1,totalTokenCount:9999},
      eventCount:42,usage:{inputTokens:20,outputTokens:3,cacheReadTokens:8,cacheWriteTokens:2}});
  `,'','zcode');
  assert.equal(f.run('start').state,'done');
  assert.deepEqual(f.run('report').tokens,{input:40,output:6,cacheRead:16,cacheWrite:4});
});

test('Claude stream uses unattended editing and only counts the final result',t=>{
  const f=fixture(t,`
    const args=process.argv;
    assert.equal(args[args.indexOf('--output-format')+1],'stream-json');
    assert.ok(args.includes('--verbose') && args.includes('--no-session-persistence'));
    assert.equal(args[args.indexOf('--permission-prompts')+1],'none');
    assert.ok(args[args.indexOf('--tools')+1].includes('Edit'));
    emit({type:'assistant',message:{usage:{input_tokens:999},content:[
      {type:'tool_use',name:'Edit',input:{text:'PRIVATE_TEXT'}}]}});
    success.result='EDITED';
  `);
  f.plan.executor.format='stream-json'; f.save();
  assert.equal(f.run('start').state,'done');
  const report=f.run('report');
  assert.deepEqual(report.attempts[0].tools,['Edit']);
  assert.equal(report.tokens.input,24);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_TEXT/);
});

test('ZCode stream records direct edits, denial overrides a later idle result',t=>{
  const f=fixture(t,`
    assert.equal(process.argv[process.argv.indexOf('--output-format')+1],'stream-json');
    assert.ok(!process.argv.includes('--json'));
    emit({type:'tool.updated',payload:{kind:'started',toolName:'Read'}});
    emit({type:'tool.updated',payload:{kind:'started',toolName:'Edit'}});
    if (id==='1.2') emit({type:'permission.resolved',payload:{decision:'deny'}});
    Object.assign(success,{response:'EDITED',projection:{status:'idle'},eventCount:12,
      usage:{inputTokens:9,outputTokens:5,cacheReadTokens:0}});
  `,'','zcode');
  f.plan.executor.format='stream-json'; f.save();
  const state=f.run('start');
  assert.deepEqual(state.completed,['1.1']);
  assert.equal(state.reason,'permission');
  assert.deepEqual(f.calls(),['work 1.1','test 1.1','work 1.2']);
  const report=f.run('report');
  assert.deepEqual(report.attempts[0].tools,['Read','Edit']);
  assert.equal(report.tokens.input,18);
  assert.equal(report.missing.cacheWrite,2);
});

test('unsupported protocol and a desktop ZCode entry are refused before launch',t=>{
  const f=fixture(t);
  f.plan.executor.format='text'; f.save();
  assert.equal(f.run('start').error,'invalid-plan');
  f.plan.executor={kind:'zcode',command:[path.join(f.cwd,'ZCode.exe')]}; f.save();
  assert.equal(f.run('start').error,'cli-entry');
  assert.equal(fs.existsSync(f.log),false);
});

for (const [name,kind,body,reason] of [
  ['blocked reply','claude',"success.result='BLOCKED: cannot edit';",'worker-failed'],
  ['denied tool','claude',"success.permission_denials=[{tool_name:'Edit'}];",'permission'],
  ['duplicate result','claude','emit(success);','missing-result'],
  ['partial line','claude',"console.log('broken');",'missing-result'],
  ['missing final','claude',"emit({type:'system',subtype:'init'});process.exit(0);",'missing-result'],
  ['cancelled turn','zcode',"emit({type:'turn.completed',payload:{resultType:'cancelled'}});",'cancelled'],
  ['failed turn','zcode',"emit({type:'turn.failed'});",'worker-failed'],
  ['busy projection','zcode',"success.projection.status='running';success.success=true;",'worker-failed'],
  ['permission client','zcode',"console.error('Error: No permission client configured for Edit');process.exit(1);",'permission'],
  ['429 without reset','zcode',"console.error('Error: HTTP 429 Too Many Requests');process.exit(1);",'rate-limit']
]) test('stream stops on '+name,t=>{
  const f=fixture(t,`
    if ('${kind}'==='zcode') Object.assign(success,{response:'EDITED',projection:{status:'idle'},eventCount:12});
    ${body}`,'',kind);
  f.plan.executor.format='stream-json'; f.save();
  assert.equal(f.run('start').reason,reason);
  assert.deepEqual(f.calls(),['work 1.1']);
});

test('worker never inherits Orca control credentials or a parent nonce',t=>{
  const f=fixture(t,`
    assert.ok(!process.env.ORCA_AGENT_SESSION_SPAWN_TOKEN);
    assert.ok(!process.env.ORCA_PAIRING_CODE);
    assert.notEqual(process.env.PIPELINE_NONCE,'dummy');
    assert.ok(process.env.PIPELINE_RUNNING);
  `);
  const env={...process.env,ORCA_AGENT_SESSION_SPAWN_TOKEN:'dummy',ORCA_PAIRING_CODE:'dummy',PIPELINE_NONCE:'dummy'};
  const r=spawnSync(process.execPath,f.args('start'),{cwd:f.cwd,env,encoding:'utf8'});
  assert.equal(JSON.parse(r.stdout).state,'done');
});

test('stream never accepts a boolean-only wrapper',t=>{
  const f=fixture(t,`
    for(const key of Object.keys(success)) delete success[key];
    Object.assign(success,{type:'result',success:true});
  `,'','zcode');
  f.plan.executor.format='stream-json'; f.save();
  assert.equal(f.run('start').reason,'worker-failed');
  assert.deepEqual(f.calls(),['work 1.1']);
});

test('ZCode JSON never accepts an error event with an idle projection',t=>{
  const f=fixture(t,`
    Object.assign(success,{type:'error',projection:{status:'idle'},response:'EDITED',eventCount:2});
  `,'','zcode');
  assert.equal(f.run('start').reason,'worker-failed');
  assert.deepEqual(f.calls(),['work 1.1']);
});

test('quota reset is independent of one process timeout and excludes user text',async()=>{
  const {resetAt}=await import('../../skills/openspec-pipeline/scripts/quota.mjs');
  const now=new Date(2026,11,17,23,51,18).getTime();
  const msg='API Error: Request rejected (429) · [1308][已达到 5 小时的使用上限。您的限额将在 2026-12-18 00:08:54 重置。]';
  assert.equal(resetAt({status:429,retryAfterMs:1060000},now),now+1060000);
  assert.equal(resetAt({error:'rate_limit',last_assistant_message:msg},now),new Date(2026,11,18,0,9,24).getTime());
  assert.equal(resetAt({result:msg},now),undefined);
  assert.equal(resetAt({status:429,cancelled:true,retryAfterMs:1},now),undefined);
});
