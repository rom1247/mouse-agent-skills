import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const scripts=fileURLToPath(new URL('../../skills/openspec-pipeline/scripts/',import.meta.url));
function setup(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'native-finalize-'));
  t.after(async ()=>{
    assert.equal(path.dirname(fs.realpathSync(base)),fs.realpathSync(os.tmpdir()));
    assert.match(path.basename(base),/^native-finalize-[\w-]{6}$/);
    await fs.promises.rm(base,{recursive:true,force:true,maxRetries:5});
    assert.equal(fs.existsSync(base),false);
  });
  const main=path.join(base,'repo 示例');
  const git=(...args)=>execFileSync('git',args,{cwd:main,encoding:'utf8',stdio:'pipe'}).trim();
  fs.mkdirSync(main);
  git('init','-q','-b','main');
  git('config','user.name','test');git('config','user.email','test@example.com');git('config','commit.gpgsign','false');
  fs.writeFileSync(path.join(main,'.gitignore'),'target/\n');
  git('add','.gitignore');git('commit','-qm','base');
  const call=(cwd,name,...args)=>{
    const p=spawnSync(process.execPath,[path.join(scripts,name+'.mjs'),...args],{cwd,encoding:'utf8'});
    assert.ok(p.stdout,p.stderr);
    const x=JSON.parse(p.stdout);
    if(!['plan','status'].includes(args[0])) assert.equal(p.status,x.error?1:x.cleanupStatus==='BLOCKED'?2:0,p.stdout);
    return x;
  };
  const {root,runId}=call(main,'pre-apply','prepare','sample');
  assert.ok(runId);
  const dir=path.join(root,'openspec/changes/sample'),file=path.join(dir,'workflow-state.json');
  const s=JSON.parse(fs.readFileSync(file));
  delete s.preparingSpecs;
  fs.writeFileSync(path.join(dir,'tasks.md'),'- [x] 1.1 Done');
  fs.writeFileSync(path.join(dir,'pipeline-report.md'),'passed');
  const digest=call(main,'desktop','sample','idle').digest;
  Object.assign(s,{phase:'CODE_REVIEW_PASSED',digest,mode:'idle',completedBatches:[1],batches:{1:['1.1']},
    gates:{strict:digest,regression:digest,reviewA:digest,reviewB:digest},
    deliveryFiles:['openspec/changes/sample/tasks.md','openspec/changes/sample/pipeline-report.md']});
  fs.writeFileSync(file,JSON.stringify(s));
  const native=(op,...args)=>call(root,'native',op,'sample',...args);
  assert.equal(native('criteria',JSON.stringify({review:'tasks only',items:[]})).items,0);
  return {root,file,main,git,runId,native,home:path.join(main,'.git/pipeline-runs',runId),
    run:(op,...args)=>call(main,'finalize',op,...(op==='audit'?[]:[runId]),...args)};
}
test('fast forward, archive, remove, report and resume once',t=>{
  const f=setup(t);
  const dir=f.git('-C',f.root,'rev-parse','--absolute-git-dir');
  const id='maven-11111111-1111-1111-1111-111111111111';
  fs.writeFileSync(path.join(dir,id+'.log'),'SECRET_SAMPLE');
  fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify({exitCode:0,elapsedMs:101,output:'SECRET_SAMPLE'}));
  const result=f.run('deliver');
  assert.equal(result.cleanupStatus,'CLEANED',JSON.stringify(result));
  assert.equal(fs.existsSync(f.root),false);
  assert.equal(f.git('branch','--list','pipeline/sample'),'');
  assert.equal(f.run('resume').cleanupStatus,'CLEANED');
  const {report}=f.run('report');
  assert.equal(report.counts.logs,1);
  assert.equal(report.counts.builds,1);
  assert.equal(report.counts.tasks,1);
  assert.equal(report.mavenMs,101);
  const folder=path.join(f.home,'archive');
  for(const n of fs.readdirSync(folder)) assert.doesNotMatch(fs.readFileSync(path.join(folder,n),'utf8'),/SECRET_SAMPLE/);
  const events=fs.readFileSync(path.join(f.main,'.git/pipeline-sample.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x).kind);
  assert.deepEqual(events,['finish','cleanup']);
  fs.appendFileSync(path.join(folder,'report.json'),' ');
  assert.equal(f.run('report').error,'archive-corrupt');
});
test('unknown ignored file blocks, later main commit is safe, audit is read only',t=>{
  const f=setup(t);
  const ignored=path.join(f.root,'target','user.txt');
  fs.mkdirSync(path.dirname(ignored));fs.writeFileSync(ignored,'mine');
  assert.equal(f.native('deliver').delivery,'merged');
  assert.equal(f.run('status').cleanupStatus,'PENDING');
  assert.equal(f.run('plan').blocker,'unowned-file');
  assert.equal(f.run('audit').runs.length,1);
  const blocked=f.run('resume');
  assert.equal(blocked.reason,'unowned-file',JSON.stringify(blocked));
  assert.equal(fs.readFileSync(ignored,'utf8'),'mine');
  assert.ok(fs.existsSync(f.file));
  fs.unlinkSync(ignored);
  f.git('commit','--allow-empty','-qm','later');
  const later=f.git('rev-parse','HEAD');
  assert.equal(f.run('resume').cleanupStatus,'CLEANED');
  assert.equal(f.git('rev-parse','HEAD'),later);
});
test('explicit hold survives resume and never removes the tree',t=>{
  const f=setup(t);
  assert.equal(f.run('deliver','--keep-worktree').cleanupStatus,'HELD');
  assert.equal(f.run('resume').cleanupStatus,'HELD');
  assert.ok(fs.existsSync(f.file));
});

test('branch cleanup resumes independently and refuses a replacement branch',t=>{
  const f=setup(t);
  f.git('branch','--set-upstream-to=main','pipeline/sample');
  const blocked=f.run('deliver');
  assert.equal(blocked.step,'branchPending',JSON.stringify(blocked));
  assert.equal(blocked.reason,'branch-changed');
  assert.ok(!fs.existsSync(f.root));
  f.git('branch','--unset-upstream','pipeline/sample');
  f.git('branch','-d','pipeline/sample');
  f.git('branch','pipeline/sample');
  assert.equal(f.run('resume').reason,'branch-changed');
  assert.equal(f.git('rev-parse','pipeline/sample'),blocked.commit);
});
test('locked tree, stale state and new branch commit stay intact',t=>{
  const f=setup(t);
  assert.equal(f.native('deliver').delivery,'merged');
  const initial=fs.readFileSync(f.file);
  fs.appendFileSync(f.file,' ');
  assert.equal(f.run('resume').reason,'checkpoint-changed');
  fs.writeFileSync(f.file,initial);
  f.git('worktree','lock',f.root);
  assert.equal(f.run('resume').reason,'tree-changed');
  f.git('worktree','unlock',f.root);
  f.git('-C',f.root,'commit','--allow-empty','-qm','new work');
  assert.equal(f.run('resume').reason,'tree-changed');
  assert.ok(fs.existsSync(f.file));
});
test('resume after branch deletion refusal does not repeat delivery',t=>{
  const f=setup(t);
  f.git('branch','--set-upstream-to=main','pipeline/sample');
  const result=f.run('deliver');
  assert.equal(result.step,'branchPending');
  f.git('branch','--unset-upstream','pipeline/sample');
  assert.equal(f.run('resume').cleanupStatus,'CLEANED');
  assert.equal(f.git('rev-parse','HEAD'),result.commit);
});


test('archive corruption prevents removal on resume, protects private files',t=>{
  const f=setup(t);
  const privateFile=path.join(f.git('-C',f.root,'rev-parse','--absolute-git-dir'),'personal.txt');
  fs.writeFileSync(privateFile,'mine');
  const blocked=f.run('deliver');
  assert.equal(blocked.reason,'unowned-git-file',JSON.stringify(blocked));
  assert.equal(fs.readFileSync(privateFile,'utf8'),'mine');
  fs.unlinkSync(privateFile);
  fs.appendFileSync(path.join(f.home,'archive','sources.json'),' ');
  assert.equal(f.run('resume').reason,'archive-corrupt');
  assert.ok(fs.existsSync(f.file));
});
test('legacy direct delivery can be held before cleanup and finish is deduplicated',t=>{
  const f=setup(t);
  assert.equal(f.native('deliver').delivery,'merged');
  assert.equal(f.native('event','finish').kind,'finish');
  assert.equal(f.native('event','finish').repeated,true);
  assert.equal(f.run('deliver','--keep-worktree').cleanupStatus,'HELD');
  assert.equal(f.run('resume').cleanupStatus,'HELD');
  assert.equal(fs.readFileSync(path.join(f.main,'.git/pipeline-sample.jsonl'),'utf8').trim().split('\n').length,1);
});


test('managed Maven output is removable but preexisting artifacts are retained',async t=>{
  const {inventory,recordBuild}=await import('../../skills/openspec-pipeline/scripts/runs.mjs');
  const f=setup(t);
  const run=JSON.parse(fs.readFileSync(path.join(f.home,'run.json')));
  const target=path.join(f.root,'target/classes');
  fs.mkdirSync(target,{recursive:true});
  const old=path.join(target,'old.class');
  fs.writeFileSync(old,'before');
  const before=inventory(f.root);
  fs.writeFileSync(path.join(target,'new.class'),'build');
  recordBuild(run,before);
  assert.equal(f.run('deliver').reason,'unowned-file');
  assert.equal(fs.readFileSync(old,'utf8'),'before');
  fs.unlinkSync(old);
  const result=f.run('resume');
  assert.equal(result.cleanupStatus,'CLEANED',JSON.stringify(result));
});
test('per-run writer lock blocks delivery without touching HEAD',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const f=setup(t);
  const db=new DatabaseSync(path.join(f.home,'guard.sqlite'));
  const before=f.git('rev-parse','HEAD');
  try{
    db.exec('BEGIN IMMEDIATE');
    assert.equal(f.run('deliver').error,'run-busy');
    assert.equal(f.native('deliver').error,'run-busy');
    assert.equal(f.git('rev-parse','HEAD'),before);
  }finally{db.close();}
  assert.equal(f.run('deliver').cleanupStatus,'CLEANED');
});
