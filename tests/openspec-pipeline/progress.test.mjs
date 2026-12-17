import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {card,settings,progress,consume,decide,sendOrca} from '../../skills/openspec-pipeline/scripts/progress.mjs';

const start={state:'running',stage:'work',change:'orders',completed:['1.1'],total:2,started:1000,
  owner:'sensitive-id',findings:['PRIVATE'],active:{phase:'work',task:'1.2',childPid:666}};
const finished={...start,active:null,state:'done',stage:'complete',completed:['1.1','1.2'],delivery:'merged'};
const env={ORCA_CLI_COMMAND:process.execPath,ORCA_AGENT_SESSION_ID:'01234567-1234-5678-9012-012345678901'};
const config=settings({});
function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE run(id INTEGER PRIMARY KEY,data TEXT);CREATE TABLE attempts(seq INTEGER PRIMARY KEY,data TEXT)');
  const set=s=>db.prepare('INSERT OR REPLACE INTO run VALUES (1,?)').run(JSON.stringify(s));
  set(start);
  return {db,set};
}

test('card reports task vs delivery separately and never quotes worker text or ids',()=>{
  const result=card(start,[{tokens:{input:1500,cacheRead:7},evidence:'PRIVATE'},{tokens:{input:500}}],62000);
  assert.match(result,/50%/);
  assert.match(result,/1 分 1 秒/);
  assert.match(result,/1\.2/);
  assert.match(result,/2,000 \| — \| 7/);
  assert.doesNotMatch(result,/PRIVATE|sensitive|666/);
  assert.match(card({...finished,delivery:'manual'},[]),/待人工合回/);
  assert.match(card({...finished,delivery:'review'},[]),/未提交/);
  assert.match(card({...finished,delivery:undefined,stage:undefined},[]),/未交付/);
  assert.doesNotMatch(card({...start,change:'evil\nmessage',reason:'[run](danger)'},[]),/evil|danger/);
});

test('old plans never send, invalid options cannot redirect a notification',()=>{
  assert.equal(settings().enabled,false);
  assert.equal(config.intervalMinutes,10);
  for (const option of [null,{intervalMinutes:0},{intervalMinutes:201},{intervalMinutes:1.5},
    {target:'webhook'},{enabled:'yes'},{sessionId:'other'}]) assert.throws(()=>settings(option),/invalid-progress/);
  assert.equal(decide(settings({enabled:false}),undefined,start,0),undefined);
});

test('timed summaries ignore unchanged snapshots and do not wait to signal blockers',()=>{
  const first=decide(config,undefined,start,0);
  const changed={...start,active:{task:'1.2',phase:'test'}};
  assert.equal(first.kind,'started');
  assert.equal(decide(config,first,start,600000),undefined);
  assert.equal(decide(config,first,changed,599999),undefined);
  assert.equal(decide(config,first,changed,600000).kind,'summary');
  assert.equal(decide(settings({intervalMinutes:5,skipUnchanged:false}),first,start,300000).kind,'summary');
  const review=decide(config,first,{...start,stage:'reviewA'},20);
  assert.equal(review.kind,'stage');
  assert.equal(decide(config,review,{...start,stage:'reviewB'},30),undefined);
  assert.equal(decide({...config,notifyOnStageChange:false},first,{...start,stage:'reviewA'},20),undefined);
  const blocked=decide(config,review,{...start,state:'paused'},21);
  assert.equal(blocked.kind,'blocked');
  assert.equal(decide(config,blocked,{...start,state:'paused'},22),undefined);
  assert.equal(decide(config,review,{...finished,delivery:'manual'},22).kind,'blocked');
  assert.equal(decide({...config,notifyOnBlocked:false},review,{...start,state:'takeover'},22),undefined);
  assert.equal(decide({...config,notifyOnCompleted:false},review,finished,22),undefined);
});

test('Orca checks the launching chat, queues without --now and rejects terminal targets',async()=>{
  const calls=[];
  const origin={cli:'mock',id:env.ORCA_AGENT_SESSION_ID};
  const run=async(cli,args,options)=>{
    assert.equal(cli,'mock');
    assert.equal(options.shell,undefined);
    calls.push(args);
    return {stdout:JSON.stringify({ok:true,result:{kind:'chat',orcaSessionId:origin.id}})};
  };
  await sendOrca(origin,'### Orders',run);
  assert.equal(calls[0][1],'show');
  assert.equal(calls[1][1],'send');
  assert.equal(calls[1][2],'orca_session_id:'+origin.id);
  assert.ok(!calls[1].includes('--now'));
  for (const result of [{kind:'terminal',orcaSessionId:origin.id},{kind:'chat',orcaSessionId:'other'}]) {
    await assert.rejects(sendOrca(origin,'card',async()=>({stdout:JSON.stringify({ok:true,result})})),/unbound-chat/);
  }
});

test('Orca failure stays local, later events can be sent, a different chat cannot take over',async t=>{
  const {db}=fixture(t);
  const sent=[];
  const send=async (_,body)=>{sent.push(body);if(sent.length===1) throw Error('private error');};
  const n=progress(db,config,()=>[],start,{env,send});
  n.emit({...start,stage:'regression'});
  await n.close({...start,state:'paused',reason:'permission'});
  assert.equal(sent.length,3);
  assert.match(sent[2],/权限不足/);
  assert.deepEqual(consume(db).events,[]);
  assert.deepEqual(consume(db,0).events,[]);
  const other={...env,ORCA_AGENT_SESSION_ID:'12345678-1234-5678-9012-012345678901'};
  const resumed=progress(db,config,()=>[],start,{env:other,send,resume:true});
  await resumed.close(finished);
  assert.equal(sent.length,3);
  assert.deepEqual(db.prepare('SELECT delivery FROM progress_events ORDER BY seq').all().map(x=>x.delivery),
    ['failed','accepted','accepted','unbound','unbound']);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM progress_meta').all()),/01234567-/);
});

test('resume without an original binding cannot inherit the new chat',async t=>{
  const {db}=fixture(t);
  let count=0;
  const n=progress(db,config,()=>[],start,{env,resume:true,send:async()=>count++});
  await n.close(finished);
  assert.equal(count,0);
  assert.equal(n.warning,'unbound');
  assert.equal(n.start.delivery,'unbound');
  assert.equal(consume(db).events.at(-1).kind,'completed');
});

test('muted completion never shows an old running summary on the final poll',async t=>{
  const {db,set}=fixture(t);
  const n=progress(db,settings({target:'zcode',notifyOnCompleted:false}),()=>[],start,{env});
  n.emit({...start,stage:'regression'});
  set(finished);
  await n.close(finished);
  const last=consume(db);
  assert.equal(last.stop,true);
  assert.deepEqual(last.events,[]);
});

test('interruption respects disabled blocker notifications and closes both watchers',t=>{
  const {db,set}=fixture(t);
  progress(db,settings({target:'local',notifyOnBlocked:false}),()=>[],start,{env,detached:true});
  set({...start,pid:2147483647});
  for (const batch of [consume(db),consume(db,0)]) {
    assert.deepEqual(batch.events,[]);
    assert.equal(batch.stop,true);
  }
});

test('detached card, ZCode coalescing cursor and independent Claude Monitor cursor',async t=>{
  const {db,set}=fixture(t);
  const n=progress(db,settings({target:'zcode'}),()=>[],start,{env,detached:true});
  assert.equal(n.start.delivery,'launch');
  assert.deepEqual(consume(db).events,[]);
  n.emit({...start,stage:'regression'});
  n.emit({...start,stage:'reviewA'});
  assert.equal(consume(db).events[0].seq,3);
  assert.deepEqual(consume(db).events,[]);
  set(finished);
  await n.close(finished);
  const last=consume(db);
  assert.equal(last.stop,true);
  assert.equal(last.events[0].kind,'completed');
  assert.equal(consume(db).events.length,0);
  assert.deepEqual(consume(db,n.start.seq).events.map(e=>e.kind),['stage','stage','completed']);
});

test('poll detects an interrupted scheduler and does not keep repeating the same alert',t=>{
  const {db,set}=fixture(t);
  progress(db,settings({target:'local'}),()=>[],start,{env});
  set({...start,pid:2147483647});
  const out=consume(db);
  assert.equal(out.stop,true);
  assert.match(out.events[0].card,/已中断/);
  assert.equal(consume(db).events.length,0);
});

test('clock flushes progress during a long worker and stops after final delivery',async t=>{
  t.mock.timers.enable({apis:['Date','setInterval'],now:10000});
  const {db}=fixture(t);
  const n=progress(db,settings({target:'local',intervalMinutes:5}),()=>[],start,{env,detached:true});
  const current={...start,active:{phase:'test',task:'1.2'}};
  n.listen(()=>current);
  t.mock.timers.tick(299999);
  assert.equal(consume(db).events.length,0);
  t.mock.timers.tick(1);
  assert.equal(consume(db).events[0].kind,'summary');
  t.mock.timers.tick(300000);
  assert.equal(consume(db).events.length,0);
  await n.close(finished);
  assert.equal(consume(db).events[0].kind,'completed');
  t.mock.timers.tick(300000);
  assert.equal(consume(db).events.length,0);
});
