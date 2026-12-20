import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const scripts=fileURLToPath(new URL('../../skills/openspec-pipeline/scripts/',import.meta.url));
const runner=path.join(scripts,'runner.mjs');
const dir='openspec/changes/sample/';
const spec='## ADDED Requirements\n\n### Requirement: Total\nThe system SHALL compute the total.\n\n#### Scenario: Addition\n- **WHEN** a number is provided\n- **THEN** the total is returned\n';
const artifacts={'tasks.md':'- [ ] 1.1 Calculate total\n','specs/total/spec.md':spec,
  'proposal.md':'## Why\n\nWe need to sum small orders for customers.\n\n## What Changes\n\n- Add total\n','design.md':'Calculate total.'};

function fixture(t,behavior='ok') {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'full plan '));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:6}));
  const main=path.join(base,'project');
  const root=main+'-pipeline-sample';
  const git=(...args)=>execFileSync('git',['-C',main,...args],{stdio:'pipe',encoding:'utf8'}).trim();
  fs.mkdirSync(path.join(main,dir,'specs/total'),{recursive:true});
  fs.writeFileSync(path.join(main,dir,'explore.md'),'Approved: sum the order.');
  fs.writeFileSync(path.join(main,'total.js'),'before');
  git('init','-q','-b','main');
  git('config','user.name','Test');
  git('config','user.email','test@example.com');
  git('config','commit.gpgsign','false');
  git('add','.');
  git('commit','-qm','initial');
  const script=(name,code)=>{
    const file=path.join(base,name+'.mjs');
    fs.writeFileSync(file,`import fs from 'node:fs';
      const id=process.env.PIPELINE_TASK, mode=${JSON.stringify(behavior)}, dir=${JSON.stringify(dir)};
      const log=${JSON.stringify(path.join(base,'events'))};
      fs.appendFileSync(log,id+'\\n');
      const send=data=>console.log(JSON.stringify(data));
      ${code}`);
    return [process.execPath,file];
  };
  const command=script('model',`
    if(mode==='quota'&&id==='plan'&&!fs.existsSync(log+'.once')) {
      fs.writeFileSync(log+'.once','1');
      send({status:429,retryAfterMs:90000});process.exit(1);
    }
    if(mode==='codex') {
      const args=process.argv.slice(2);
      const sandbox=['plan','1.1'].includes(id)?'workspace-write':'read-only';
      if(args[0]!=='exec'||!args.includes('--json')||args.at(-1)!=='-'||
         args[args.indexOf('--sandbox')+1]!==sandbox||!args.includes('--no-subagents')||
         !fs.readFileSync(0,'utf8').includes('openspec/changes/sample/')) throw Error('bad codex invocation');
    }
    let result='EDITED';
    if (id==='plan') {
      fs.mkdirSync(dir+'specs/total',{recursive:true});
      for (const [key,value] of Object.entries(${JSON.stringify(artifacts)})) fs.writeFileSync(dir+key,value);
    } else if (id==='1.1') {
      if (mode==='blocked' && !fs.existsSync(log+'.blocked')) {
        fs.writeFileSync(log+'.blocked','1');
        fs.writeFileSync(dir+'design.md','Changed during failure');
        send({type:'result',subtype:'success',is_error:false,result:'BLOCKED'});
        process.exit(0);
      }
      fs.writeFileSync('total.js','calculated');
      fs.writeFileSync(dir+'tasks.md','- [x] 1.1 Calculate total\\n');
    } else if (id==='fix') {
      fs.appendFileSync('total.js',' fixed');
    } else {
      if (mode==='zcode') {
        if (!process.argv.includes('ApplyPatch') || !process.argv.includes('Edit') || !process.argv.includes('Write'))
          throw Error('review must disable editing');
      } else if (mode!=='codex' && !process.argv.includes('Read')) throw Error('review needs Read only');
      const issue=id==='reviewB' && (mode==='limit' || (mode==='fix' && !fs.readFileSync('total.js','utf8').includes('fixed')));
      result=JSON.stringify({verdict:issue?'block':'pass',findings:issue?['total.js:1 missing empty case']:[],evidence:'checked total.js'});
      if (id==='reviewA' && mode==='write') fs.writeFileSync('total.js','tampered');
      if (id==='reviewA' && mode==='bad') result='LGTM';
      if (id==='reviewB' && mode==='dirty') fs.writeFileSync(${JSON.stringify(path.join(main,'user.txt'))},'untouched');
    }
    if (mode==='codex') {
      send({type:'thread.started',thread_id:'test'});
      send({type:'turn.started'});
      send({type:'item.completed',item:{type:'agent_message',text:result}});
      send({type:'turn.completed',usage:{input_tokens:9,cached_input_tokens:3,output_tokens:2}});
    } else if (mode==='zcode') send({type:'result',response:result,projection:{status:'idle'},eventCount:1,usage:{inputTokens:1}});
    else send({type:'result',subtype:'success',is_error:false,result,model:'local-test',usage:{input_tokens:1,output_tokens:2}});`);
  const check=script('test',`
    if (mode==='interrupted' && id==='1.1' && !fs.existsSync(log+'.stopped')) {
      fs.writeFileSync(log+'.stopped','1');
      process.exit(3);
    }
    if (mode==='baseline' && id==='regression') {
      send({nonce:process.env.PIPELINE_NONCE,passed:['total'],failed:['old']});
      process.exit(1);
    }
    const fail=((mode==='red' && id==='regression') || (mode==='task' && id==='1.1')) &&
      !fs.readFileSync('total.js','utf8').includes('fixed');
    send({nonce:process.env.PIPELINE_NONCE,passed:fail?[]:['total'],failed:fail?['total']:[]});`);
  const plan={change:'sample',branch:'pipeline/sample',baseSha:git('rev-parse','HEAD'),timeoutMs:12000,
    executor:{kind:'claude',command},tasks:[{id:'1.1',files:['total.js'],test:check,expect:['total']}],
    pipeline:{mainBranch:'main',delivery:'ff-only',specFiles:['specs/total/spec.md'],regression:{test:check,expect:['total']}}};
  const file=path.join(base,'plan.json');
  const run=(verb,...args)=>{
    fs.writeFileSync(file,JSON.stringify(plan));
    const r=spawnSync(process.execPath,[runner,verb,...(['launch','resume'].includes(verb)?[file]:[]),...args],
      {cwd:verb==='launch'?main:root,encoding:'utf8',timeout:90000,env:{...process.env,OPENSPEC_TELEMETRY:'0'}});
    assert.ok(r.stdout,r.stderr||String(r.error));
    return JSON.parse(r.stdout);
  };
  return {base,main,root,plan,run,git};
}

test('failed worker touching specs cannot skip validation on checked resume',t=>{
  const f=fixture(t,'blocked');
  assert.equal(f.run('launch').state,'paused');
  assert.equal(f.run('resume','--checked').delivery,'merged');
  assert.equal(f.run('report').attempts.filter(a=>a.task==='specReview').length,2);
});

test('interrupted first task can be rechecked after manual fixes',t=>{
  const f=fixture(t,'interrupted');
  assert.equal(f.run('launch').state,'paused');
  fs.writeFileSync(path.join(f.root,'total.js'),'verified after manual fix');
  const out=f.run('resume','--checked');
  assert.equal(out.delivery,'merged',JSON.stringify(out));
  assert.equal(fs.readFileSync(path.join(f.main,'total.js'),'utf8'),'verified after manual fix');
});

test('retry failed commit only with identical staged files and fresh hook execution',t=>{
  const f=fixture(t);
  const hook=path.join(f.base,'hooks','pre-commit');
  fs.mkdirSync(path.dirname(hook));
  f.git('config','core.hooksPath',path.dirname(hook));
  fs.writeFileSync(hook,'#!/bin/sh\nexit 1\n',{mode:0o755});
  const paused=f.run('launch');
  assert.equal(paused.reason,'commit-failed',JSON.stringify(paused));
  fs.writeFileSync(hook,'#!/bin/sh\nexit 0\n');
  fs.writeFileSync(path.join(f.root,'total.js'),'unreviewed');
  assert.equal(f.run('resume','--checked').error,'staging-mismatch');
  fs.writeFileSync(path.join(f.root,'total.js'),'calculated');
  assert.equal(f.run('resume','--checked').delivery,'merged');
});

test('only declared baseline failures may remain after regression',t=>{
  const f=fixture(t,'baseline');
  f.plan.pipeline.regression.baselineFailed=['old'];
  assert.equal(f.run('launch').delivery,'merged');
  assert.deepEqual(f.run('report').attempts.find(a=>a.task==='regression').baseline,['old']);
});

test('Codex plan compilation respects explicit and unambiguous host selection without launch',t=>{
  const f=fixture(t);
  const input=path.join(f.base,'manifest.json');
  const {change,tasks,pipeline:{specFiles,regression},executor:{command}}=f.plan;
  fs.writeFileSync(input,JSON.stringify({change,tasks,specFiles,regression,executor:{kind:'codex',command}}));
  function compile(engine,env,output) {
    const r=spawnSync(process.execPath,[path.join(scripts,'plan.mjs'),engine,input,path.join(f.base,output),'--no-merge'],
      {cwd:f.main,env:{...process.env,CLAUDECODE:'',CODEX_THREAD_ID:'test',...env},encoding:'utf8'});
    return JSON.parse(r.stdout);
  }
  assert.equal(compile('codex',{},'explicit').launched,false);
  fs.writeFileSync(input,JSON.stringify({change,tasks,specFiles,regression}));
  assert.equal(compile('auto',{CLAUDECODE:'1'},'conflict').error,'engine-required');
  const bin=path.join(f.base,'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin,'codex.exe'),'');
  const env={PATH:bin+path.delimiter+process.env.PATH};
  const out=compile('auto',env,'auto');
  assert.equal(out.kind,'codex',JSON.stringify(out));
  assert.equal(out.delivery,'review');
  assert.equal(out.launched,false);
});

test('Codex exec streams receipts and runs isolated read-only reviews',t=>{
  const f=fixture(t,'codex');
  f.plan.executor.kind='codex';
  f.plan.progress={target:'codex'};
  f.plan.pipeline.delivery='review';
  const out=f.run('launch');
  assert.equal(out.stage,'complete',JSON.stringify(out));
  const reviews=f.run('report').attempts.filter(a=>a.task.startsWith('review'));
  assert.equal(reviews.length,2);
  assert.equal(reviews[0].tokens.cacheRead,3);
  assert.equal(reviews[0].tokens.input,9);
  assert.equal(f.git('rev-parse',f.plan.branch),f.plan.baseSha);
});

test('ZCode native stream runs both read-only reviewers and stops before commit in review mode',t=>{
  const f=fixture(t,'zcode');
  Object.assign(f.plan.executor,{kind:'zcode',format:'stream-json'});
  f.plan.pipeline.delivery='review';
  const out=f.run('launch');
  assert.equal(out.stage,'complete',JSON.stringify(out));
  const review=f.run('report').attempts.filter(a=>a.task.startsWith('review'));
  assert.equal(review.length,2);
  assert.equal(review[0].tokens.input,1);
  assert.equal(f.git('rev-parse',f.plan.branch),f.plan.baseSha);
});

test('launch generates specs, fixes a blocker, rechecks, reviews twice and fast-forwards',t=>{
  const f=fixture(t,'fix');
  const out=f.run('launch');
  assert.equal(out.delivery,'merged',JSON.stringify(out));
  assert.equal(f.git('rev-parse','HEAD'),out.commit);
  assert.equal(f.git('status','--porcelain'),'');
  assert.match(fs.readFileSync(out.report,'utf8'),/merged/);
  assert.equal(fs.readFileSync(path.join(f.main,'total.js'),'utf8'),'calculated fixed');
  const attempts=f.run('report').attempts;
  assert.deepEqual(attempts.map(a=>a.task),['plan','validate','specReview','1.1','regression','reviewA','reviewB',
    'fix','1.1','regression','reviewA','reviewB','deliver']);
  assert.equal(attempts[8].recheck,true);
  assert.equal(f.run('status').state,'done');
});

test('detached CLI persists its startup and automatically repairs a failed task',async t=>{
  const f=fixture(t,'task');
  f.plan.progress={target:'claude',intervalMinutes:15};
  const start=f.run('launch','--detach');
  assert.equal(start.state,'launched',JSON.stringify(start));
  assert.equal(start.progress.target,'claude');
  assert.equal(start.progress.intervalMinutes,15);
  assert.match(start.progress.card,/任务验收/);
  let out=f.run('status');
  const until=Date.now()+60000;
  while (out.state==='running' && Date.now()<until) {
    await new Promise(resolve=>setTimeout(resolve,400));
    out=f.run('status');
  }
  assert.equal(out.delivery,'merged',JSON.stringify([out,f.run('report').attempts.at(-1)]));
  assert.equal(out.codeRounds,1);
  const read=(...args)=>execFileSync(process.execPath,[path.join(scripts,'progress.mjs'),args[0],start.root,...args.slice(1)],
    {encoding:'utf8',stdio:'pipe',timeout:5000}).trim();
  const events=read('watch',String(start.progress.seq)).split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(events.map(e=>e.kind),['stage','stage','stage','stage','completed']);
  assert.match(events.at(-1).card,/已合回主分支/);
  assert.ok(JSON.parse(read('events')).every(e=>['launch','local'].includes(e.delivery)));
  assert.equal(JSON.parse(read('poll')).events[0].kind,'completed');
  assert.equal(JSON.parse(read('poll')).events.length,0);
  assert.match(read('card'),/100%/);
});

test('new regression failure is repaired before review, review delivery never commits',t=>{
  const f=fixture(t,'red');
  f.plan.pipeline.delivery='review';
  const out=f.run('launch');
  assert.equal(out.state,'done',JSON.stringify(out));
  assert.equal(out.codeRounds,1);
  assert.equal(f.git('rev-parse','HEAD'),f.plan.baseSha);
  assert.equal(f.git('rev-parse',f.plan.branch),f.plan.baseSha);
});

for (const [mode,reason] of [['write','scope'],['bad','invalid-review'],['limit','repair-limit'],['dirty','main-changed']]) {
  test('no unsafe merge: '+reason,t=>{
    const f=fixture(t,mode);
    const out=f.run('launch');
    assert.equal(out.reason,reason,JSON.stringify(out));
    assert.equal(out.state,'paused');
    assert.equal(f.git('rev-parse','HEAD'),f.plan.baseSha);
    if (mode==='limit') assert.equal(f.run('resume','--checked').reason,reason);
    if (mode==='dirty') {
      assert.equal(fs.readFileSync(path.join(f.main,'user.txt'),'utf8'),'untouched');
      fs.unlinkSync(path.join(f.main,'user.txt'));
      assert.equal(f.run('resume','--checked').delivery,'merged');
    }
  });
}

test('full plan defaults to ff-only but respects the shared native delivery lock',t=>{
  const f=fixture(t);
  delete f.plan.pipeline.delivery;
  const lock=path.join(f.main,'.git','openspec-delivery.lock');
  fs.writeFileSync(lock,'native');
  assert.equal(f.run('launch').reason,'delivery-busy');
  fs.unlinkSync(lock);
  assert.equal(f.run('resume','--checked').delivery,'merged');
});

test('long reset survives command timeout in SQLite, pause cancels without a model retry',async t=>{
  const f=fixture(t,'quota');
  const launched=f.run('launch','--detach');
  assert.equal(launched.state,'launched');
  try {
    let state;
    for(let i=0;i<30;i++) {
      state=f.run('status');
      if(state.retryAt||state.state!=='running') break;
      await new Promise(done=>setTimeout(done,100));
    }
    assert.ok(state.retryAt>Date.now()+60000);
    assert.equal(state.state,'running');
  } finally {
    f.run('pause');
    for(let i=0;i<30&&f.run('status').state==='running';i++)
      await new Promise(done=>setTimeout(done,100));
  }
  assert.equal(f.run('status').state,'paused');
  assert.equal(f.run('report').attempts.length,1);
});
