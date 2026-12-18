import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../../skills/openspec-pipeline/scripts/',import.meta.url));

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'desktop test '));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:5}));
  const main = path.join(base,'repo');
  const work = path.join(base,'工作区 sample');
  const git = (...args)=>execFileSync('git',args,{encoding:'utf8',cwd:base,stdio:'pipe'}).trim();
  git('init','-q','-b','main',main);
  fs.writeFileSync(path.join(main,'file'),'before');
  git('-C',main,'add','file');
  git('-C',main,'-c','user.name=test','-c','user.email=test@example.com','commit','-qm','init');
  const state = {changeName:'sample',mainBranch:'main',worktreeBranch:'pipeline/sample',
    worktreePath:work,baseSha:git('-C',main,'rev-parse','HEAD'),phase:'INIT',completedBatches:[]};
  const dir = path.join(work,'openspec','changes','sample');
  const save = ()=>fs.writeFileSync(path.join(dir,'workflow-state.json'), JSON.stringify(state));
  const create = ()=>{
    git('-C',main,'worktree','add','-q','-b',state.worktreeBranch,work);
    fs.mkdirSync(dir,{recursive:true});
    save();
  };
  const run = (cwd,script,...args)=>{
    const r = spawnSync(process.execPath,[path.join(scripts,script+'.mjs'),...args],{cwd,encoding:'utf8'});
    assert.ok(r.stdout, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(r.status,out.error ? 1 : 0);
    return out;
  };
  const inspect = (...args)=>run(main,'desktop','sample',...args);
  return {main,work,git,dir,state,save,create,run,inspect};
}

test('preflight discovers the linked worktree from either session without changing it', t=>{
  const f = fixture(t);
  assert.equal(f.inspect('idle').action,'prepare-worktree');
  assert.equal(f.git('-C',f.main,'status','--porcelain'),'');
  f.create();
  const first = f.inspect('idle');
  assert.equal(first.root,fs.realpathSync(f.work));
  assert.equal(first.review,'serial-foreground');
  assert.equal(first.action,'plan');
  assert.deepEqual(first,f.run(f.work,'desktop','sample','idle'));
  assert.equal(f.inspect('normal').review,'parallel-if-available');
  assert.equal(f.inspect('idle','--deliver').error,'usage');
  assert.equal(f.run(f.main,'desktop','../sample','idle').error,'usage');
  assert.deepEqual(fs.readdirSync(f.dir),['workflow-state.json']);
});

test('unfinished work takes precedence over verified batches and file changes invalidate evidence',t=>{
  const f = fixture(t);
  f.create();
  Object.assign(f.state,{phase:'APPLYING',digest:f.inspect('idle').digest,completedBatches:[1],
    inFlight:{batch:2,operation:'apply'}});
  f.save();
  fs.writeFileSync(path.join(f.work,'file'),'after');
  const out = f.inspect('normal');
  assert.equal(out.action,'reconcile');
  assert.deepEqual(out.completedBatches,[1]);
  assert.equal(out.inFlight.batch,2);
  f.state.inFlight = null;
  f.save();
  assert.equal(f.inspect('idle').action,'revalidate');
  f.state.digest = out.digest;
  f.save();
  fs.writeFileSync(path.join(f.dir,'pipeline-report.md'),'report');
  assert.equal(f.inspect('idle').action,'resume-batches');
  fs.writeFileSync(path.join(f.work,'new file'),'x');
  assert.equal(f.inspect('idle').action,'revalidate');
});

test('idle defaults to safe delivery, opt-out survives resume',t=>{
  const f = fixture(t);
  f.create();
  Object.assign(f.state,{phase:'CODE_REVIEW_PASSED',digest:f.inspect('normal').digest});
  f.save();
  assert.equal(f.inspect('normal').action,'delivery-checks');
  assert.equal(f.inspect('idle').action,'delivery-checks');
  assert.equal(f.inspect('idle','--no-merge').action,'handoff');
  f.state.mode='idle';
  f.save();
  assert.equal(f.inspect('normal').action,'delivery-checks');
  f.state.mode='normal';
  f.state.requireDelivery=true;
  f.save();
  assert.equal(f.inspect('normal').action,'handoff');
  assert.equal(f.inspect('normal','--deliver').action,'delivery-checks');
  fs.writeFileSync(path.join(f.work,'file'),'later');
  assert.equal(f.inspect('normal','--deliver').action,'revalidate');
});

test('pause, abort and invalid worktree prevent automatic continuation', t=>{
  const f = fixture(t);
  f.create();
  for (const [phase,action] of [['SPEC_PAUSED','await-confirmation'],['ABORTED','resolve-blocker'],
    ['COMPLETED','done'],['APPLIED','revalidate'],['REVIEW_PASSED','revalidate']]) {
    f.state.phase=phase;
    f.save();
    assert.equal(f.inspect('idle').action,action);
  }
  f.state.worktreePath=f.main;
  f.save();
  assert.equal(f.inspect('normal').error,'workspace-mismatch');
});

test('malformed delivery policy and renamed worktrees cannot silently start a normal run',t=>{
  const f = fixture(t);
  f.create();
  Object.assign(f.state,{phase:'CODE_REVIEW_PASSED',digest:f.inspect('idle').digest,
    mode:'normal',requireDelivery:'true'});
  f.save();
  assert.equal(f.inspect('normal').error,'invalid-state');
  f.state.requireDelivery=true;
  f.state.mode='unknown';
  f.save();
  assert.equal(f.inspect('normal').error,'invalid-state');
  f.state.mode='idle';
  f.save();
  f.git('-C',f.work,'branch','-m','renamed');
  assert.equal(f.inspect('normal').error,'ambiguous-worktree');
});

test('desktop and SQLite runner refuse to take over each other’s worktree',t=>{
  const f = fixture(t);
  f.create();
  const db = path.join(f.git('-C',f.work,'rev-parse','--absolute-git-dir'),'pipeline.sqlite');
  assert.equal(f.run(f.work,'runner','status').error,'workflow-worktree');
  assert.equal(fs.existsSync(db),false);
  fs.writeFileSync(db,'');
  assert.equal(f.inspect('idle').error,'local-runner-worktree');
});

test('native idle delivery shares repository lock, verifies evidence and fast-forwards once',t=>{
  const f=fixture(t);
  f.create();
  for (const [k,v] of [['user.name','test'],['user.email','test@example.com'],['commit.gpgsign','false']])
    f.git('-C',f.main,'config',k,v);
  fs.writeFileSync(path.join(f.work,'file'),'after');
  fs.writeFileSync(path.join(f.dir,'tasks.md'),'- [x] 1.1 Works');
  fs.writeFileSync(path.join(f.dir,'pipeline-report.md'),'passed');
  const digest=f.inspect('idle').digest;
  Object.assign(f.state,{mode:'idle',phase:'CODE_REVIEW_PASSED',digest,envBlockedTasks:[],completedBatches:[1],batches:{1:['1.1']},
    gates:{strict:digest,regression:digest,reviewA:digest,reviewB:digest},
    deliveryFiles:['file','openspec/changes/sample/tasks.md','openspec/changes/sample/pipeline-report.md']});
  f.save();
  const deliver=()=>f.run(f.work,'native','deliver','sample');
  const lock=path.join(f.main,'.git','openspec-delivery.lock');
  fs.writeFileSync(lock,'occupied');
  assert.equal(deliver().error,'delivery-busy');
  fs.unlinkSync(lock);
  f.state.gates.reviewA='old';f.save();
  assert.equal(deliver().error,'unverified');
  f.state.gates.reviewA=digest;f.save();
  assert.equal(deliver().delivery,'merged');
  assert.equal(f.git('-C',f.main,'rev-parse','HEAD'),f.git('-C',f.work,'rev-parse','HEAD'));
  assert.equal(f.inspect('idle').action,'done');
  assert.equal(f.git('-C',f.main,'ls-files','*workflow-state.json'),'');
});

test('native cards separate checked tasks from acceptance and events survive outside source',t=>{
  const f=fixture(t);f.create();
  Object.assign(f.state,{phase:'APPLYING',executionStatus:'RUNNING',completedBatches:[1],batches:{1:['1.1']}});
  f.save();
  fs.writeFileSync(path.join(f.dir,'tasks.md'),'- [x] 1.1 first\n- [x] 2.1 partial');
  assert.match(f.run(f.work,'native','card','sample').markdown,/1 \/ 2.*[\s\S]+已勾选 2 \/ 2/);
  const e=f.run(f.work,'native','event','sample','batch');
  assert.equal(e.accepted,1);
  assert.ok(e.log.startsWith(path.join(f.main,'.git')));
  assert.equal(JSON.parse(fs.readFileSync(e.log)).checked,2);
  fs.writeFileSync(path.join(f.work,'TestBase.java'),'v1');
  assert.equal(f.run(f.work,'context').changed,1);
  assert.equal(f.run(f.work,'context').changed,0);
  fs.writeFileSync(path.join(f.work,'TestBase.java'),'v2');
  assert.equal(f.run(f.work,'context').changed,1);
});

test('manual planner prepares an external immutable plan without launching', t=>{
  const f=fixture(t);
  const dir=path.join(f.main,'openspec/changes/sample');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'explore.md'),'Approved');
  f.git('-C',f.main,'add','.');
  f.git('-C',f.main,'-c','user.name=test','-c','user.email=test@example.com','commit','-qm','explore');
  const src=path.join(f.main,'..','input.json'),out=path.join(f.main,'..','plan.json');
  const check={test:['node','verify.mjs'],expect:['sample']};
  fs.writeFileSync(src,JSON.stringify({change:'sample',executor:{kind:'claude',command:[process.execPath]},
    tasks:[{...check,id:'1',files:['file']}],specFiles:['specs/sample/spec.md'],regression:check}));
  const result=f.run(f.main,'plan','claude',src,out,'--no-merge');
  assert.equal(result.launched,false);
  assert.equal(JSON.parse(fs.readFileSync(out)).pipeline.delivery,'review');
  assert.equal(f.run(f.main,'plan','claude',src,out).error,'plan-failed');
  assert.equal(f.git('-C',f.main,'branch','--list','pipeline/sample'),'');
});

test('watchdog binds only the original ordinary session and rejects idle tasks',t=>{
  const f=fixture(t);f.create();
  const invoke=(verb,session='11111111-1111-1111-1111-111111111111',event={})=>{
    const p=spawnSync(process.execPath,[path.join(scripts,'watchdog.mjs'),verb,'sample'],{
      cwd:f.work,encoding:'utf8',input:JSON.stringify(event),env:{...process.env,
        ORCA_AGENT_SESSION_ID:session,ORCA_CLI_COMMAND:process.execPath}});
    return JSON.parse(p.stdout);
  };
  f.state.mode='idle';f.save();
  assert.equal(invoke('arm').error,'inactive');
  f.state.mode='normal';f.save();
  assert.equal(invoke('arm').status,'armed');
  assert.equal(invoke('status','22222222-2222-2222-2222-222222222222').error,'unbound');
  assert.equal(invoke('hook',undefined,{hook_event_name:'StopFailure',error:'rate_limit',cwd:f.work}).status,'unknown-reset');
  assert.equal(invoke('cancel').status,'cancelled');
});

test('prerequisite archive accepts only a separate prior change and its own specs',t=>{
  const f=fixture(t);
  const source='openspec/changes/old',dest='openspec/changes/archive/2026-12-18-old';
  const commit=dir=>{
    f.git('-C',dir,'add','.');
    f.git('-C',dir,'-c','user.name=test','-c','user.email=test@example.com','commit','-qm','test');
    return f.git('-C',dir,'rev-parse','HEAD');
  };
  fs.mkdirSync(path.join(f.main,source,'specs/users'),{recursive:true});
  fs.writeFileSync(path.join(f.main,source,'specs/users/spec.md'),'ready');
  fs.writeFileSync(path.join(f.main,source,'tasks.md'),'- [x] 1.1 done');
  const base=commit(f.main);
  f.git('-C',f.main,'worktree','add','-q','-b','archive/old',f.work);
  fs.mkdirSync(path.dirname(path.join(f.work,dest)),{recursive:true});
  fs.renameSync(path.join(f.work,source),path.join(f.work,dest));
  fs.mkdirSync(path.join(f.work,'openspec/specs/users'),{recursive:true});
  fs.writeFileSync(path.join(f.work,'openspec/specs/users/spec.md'),'ready');
  const sha=commit(f.work);
  const merge=name=>f.run(f.work,'prerequisite',name,'old','main',base,sha);
  assert.equal(merge('old').error,'usage');
  assert.equal(merge('next').commit,sha);
  assert.equal(f.git('-C',f.main,'rev-parse','HEAD'),sha);
});
