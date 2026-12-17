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

test('only explicit ordinary delivery can hand off a verified idle run',t=>{
  const f = fixture(t);
  f.create();
  Object.assign(f.state,{phase:'CODE_REVIEW_PASSED',digest:f.inspect('normal').digest});
  f.save();
  assert.equal(f.inspect('normal').action,'delivery-checks');
  assert.equal(f.inspect('idle').action,'handoff');
  f.state.mode='idle';
  f.save();
  assert.equal(f.inspect('normal').action,'handoff');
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
