import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {hash} from '../../skills/openspec-pipeline/scripts/workspace.mjs';
const scripts=fileURLToPath(new URL('../../skills/openspec-pipeline/scripts/',import.meta.url));
function setup(t,project=false){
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
  if(project){
    fs.writeFileSync(path.join(main,'pom.xml'),'<project/>');
    fs.mkdirSync(path.join(main,'src/test/java/p'),{recursive:true});
    fs.writeFileSync(path.join(main,'src/test/java/p/Old.java'),'package p;\nclass Old {\n@Ignore\npublic void skip() {}\n}');
    fs.writeFileSync(path.join(main,'src/test/java/p/Api.java'),'package p; class Api {}');
    git('add','pom.xml','src');
  }
  git('add','.gitignore');git('commit','-qm','base');
  const call=(cwd,name,...args)=>{
    const p=spawnSync(process.execPath,[path.join(scripts,name+'.mjs'),...args],{cwd,encoding:'utf8'});
    assert.ok(p.stdout,p.stderr);
    const x=JSON.parse(p.stdout);
    if(!['plan','status'].includes(args[0])) assert.equal(p.status,x.error?1:x.cleanupStatus==='BLOCKED'||x.action==='blocked'?2:0,p.stdout);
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
  stubValidator({home:path.join(main,'.git/pipeline-runs',runId)},t);
  for(const gate of (project?['spec','strict']:['spec','strict','regression','reviewA','reviewB'])){
    const result=native('gate',JSON.stringify({gate,digest,evidence:'test',dispatch:gate,passed:true}));
    assert.equal(result.gate,gate,JSON.stringify(result));
  }
  return {root,file,main,git,runId,native,call,home:path.join(main,'.git/pipeline-runs',runId),
    run:(op,...args)=>call(main,'finalize',op,...(op==='audit'?[]:[runId]),...args)};
}
function stubValidator(f,t){
  const stub=path.join(f.home,'bin'),win=path.join(stub,'node_modules/@fission-ai/openspec/bin');
  fs.mkdirSync(win,{recursive:true});
  fs.writeFileSync(path.join(win,'openspec.js'),'process.exit(0)');
  fs.writeFileSync(path.join(stub,'openspec'),'#!/bin/sh\nexit 0\n',{mode:0o755});
  const saved=process.env.PATH;
  process.env.PATH=stub+path.delimiter+saved;
  t.after(()=>{process.env.PATH=saved;});
}
function advanceMain(f,file='upstream.txt',text='new'){
  fs.writeFileSync(path.join(f.main,file),text);
  f.git('add','--',file);
  f.git('commit','-qm','upstream');
  return f.git('rev-parse','HEAD');
}
test('refresh isolates the candidate and invalidates the old gates',t=>{
  const f=setup(t),before=fs.readFileSync(f.file,'utf8');
  const target=advanceMain(f);
  assert.equal(f.call(f.main,'desktop','sample','idle').action,'refresh-base');
  const c=f.run('refresh-base');
  assert.equal(c.action,'review-spec',JSON.stringify(c));
  assert.equal(c.to,target);
  assert.equal(f.git('-C',c.root,'rev-parse','HEAD'),target);
  assert.equal(fs.readFileSync(f.file,'utf8'),before);
  assert.equal(f.native('deliver').error,'run-mismatch');
  const fresh=JSON.parse(fs.readFileSync(path.join(c.root,'openspec/changes/sample/workflow-state.json')));
  assert.equal(fresh.gates,undefined);
  assert.equal(fresh.coldReceipt,undefined);
  assert.equal(f.call(f.main,'desktop','sample','idle').root,c.root);
  assert.equal(f.run('status').generation,1);
  assert.ok(f.run('deliver').error);
  assert.equal(f.git('status','--porcelain'),'');
  assert.equal(f.git('rev-parse','HEAD'),target);
});
test('refresh refuses dirty primary and held delivery',t=>{
  const f=setup(t);
  advanceMain(f);
  fs.writeFileSync(path.join(f.main,'local'),'mine');
  assert.equal(f.run('refresh-base').error,'main-not-ready');
  fs.unlinkSync(path.join(f.main,'local'));
  const s=JSON.parse(fs.readFileSync(f.file));
  fs.writeFileSync(f.file,JSON.stringify({...s,deliveryPolicy:'review'}));
  assert.equal(f.run('refresh-base').error,'policy');
  assert.equal(f.run('status').root,f.root);
});
function changeFile(f,name,text){
  const s=JSON.parse(fs.readFileSync(f.file));
  s.deliveryFiles.push(name);
  fs.writeFileSync(f.file,JSON.stringify(s));
  fs.writeFileSync(path.join(f.root,name),text);
}
test('refresh refuses competing changes without touching either checkout',t=>{
  const f=setup(t);
  changeFile(f,'same.txt','mine\n');
  const target=advanceMain(f,'same.txt','theirs\n');
  const result=f.run('refresh-base');
  assert.equal(result.reason,'merge-conflict',JSON.stringify(result));
  assert.deepEqual(result.paths,['same.txt']);
  assert.equal(f.git('rev-parse','HEAD'),target);
  assert.equal(fs.readFileSync(path.join(f.root,'same.txt'),'utf8'),'mine\n');
  assert.equal(f.run('status').root,f.root);
});
test('refresh stops after two target advances and preserves both snapshots',t=>{
  const f=setup(t);
  advanceMain(f);
  const one=f.run('refresh-base');
  advanceMain(f,'two.txt');
  const two=f.run('refresh-base');
  assert.equal(two.generation,2,JSON.stringify(two));
  assert.equal(f.call(f.main,'desktop','sample','normal').root,two.root);
  advanceMain(f,'three.txt');
  assert.equal(f.run('refresh-base').error,'refresh-limit');
  assert.equal(f.run('status').root,two.root);
  assert.ok(fs.existsSync(f.file)&&fs.existsSync(one.root));
});
test('refresh combines distinct hunks then verifies a fresh candidate before ff-only',t=>{
  const f=setup(t);
  changeFile(f,'.gitignore','target/\nlocal/\n');
  // An unrelated tracked and an untracked path, both included in the declared scope.
  changeFile(f,'new.txt','payload\n');
  f.git('-C',f.root,'add','new.txt');
  const target=advanceMain(f,'.gitignore','logs/\ntarget/\n');
  const c=f.run('refresh-base');
  assert.equal(c.action,'review-spec',JSON.stringify(c));
  assert.deepEqual(c.overlap,['.gitignore']);
  const dir=path.join(c.root,'openspec/changes/sample'),file=path.join(dir,'workflow-state.json');
  const native=(op,...args)=>f.call(c.root,'native',op,'sample',...args);
  const gate=(gate,fields={})=>native('candidate-gate',JSON.stringify({gate,digest:c.digest,...fields}));
  assert.equal(gate('spec',{evidence:'reviewed upstream'}).phase,'APPLYING');
  assert.equal(native('criteria',JSON.stringify({review:'tasks only',items:[]})).items,0);
  assert.equal(gate('strict').phase,'APPLIED');
  assert.equal(gate('regression',{evidence:'non-Maven fixture'}).phase,'REGRESSION_PASSED');
  const proof={passed:true,dispatch:'A',evidence:'checked'};
  assert.equal(gate('reviewA',proof).gate,'reviewA');
  assert.equal(gate('reviewB',proof).error,'independent-review-required');
  assert.equal(gate('reviewB',{...proof,dispatch:'B'}).phase,'CODE_REVIEW_PASSED');
  const s=JSON.parse(fs.readFileSync(file));
  fs.writeFileSync(path.join(dir,'pipeline-report.md'),'revalidated');
  fs.writeFileSync(file,JSON.stringify({...s,deliveryFiles:[...c.files,'openspec/changes/sample/pipeline-report.md']}));
  const result=f.run('deliver');
  assert.equal(result.deliveryStatus,'MERGED',JSON.stringify(result));
  assert.equal(result.cleanupStatus,'CLEANED',JSON.stringify(result));
  assert.equal(f.git('rev-parse','HEAD^'),target);
  assert.equal(f.git('show','HEAD:.gitignore').replaceAll('\r',''),'logs/\ntarget/\nlocal/');
  assert.equal(f.git('show','HEAD:new.txt'),'payload');
  assert.equal(f.run('resume').commit,result.commit);
  assert.equal(f.call(f.main,'desktop','sample','idle').action,'done');
});
test('refresh preflight respects no-merge, in-flight work, undeclared paths and a switched target',t=>{
  const f=setup(t);
  const s=JSON.parse(fs.readFileSync(f.file));
  const original=advanceMain(f);
  assert.notEqual(f.call(f.main,'desktop','sample','normal','--no-merge').action,'refresh-base');
  fs.writeFileSync(f.file,JSON.stringify({...s,fixedBase:true}));
  assert.equal(f.run('refresh-base').error,'policy');
  fs.writeFileSync(f.file,JSON.stringify({...s,inFlight:{dispatch:'active'}}));
  assert.equal(f.run('refresh-base').error,'checkpoint');
  fs.writeFileSync(f.file,JSON.stringify(s));
  fs.writeFileSync(path.join(f.root,'unlisted.txt'),'private');
  assert.equal(f.run('refresh-base').error,'refresh-scope');
  f.git('checkout','-qb','other',original);
  assert.equal(f.run('refresh-base').error,'main-not-ready');
  assert.equal(f.run('status').root,f.root);
});
test('deliver refreshes an advanced target without merging or trusting manually copied gates',t=>{
  const f=setup(t);
  const target=advanceMain(f);
  const c=f.run('deliver');
  assert.equal(c.action,'review-spec',JSON.stringify(c));
  const file=path.join(c.root,'openspec/changes/sample/workflow-state.json');
  const s=JSON.parse(fs.readFileSync(file));
  const gates=Object.fromEntries(['strict','regression','reviewA','reviewB'].map(k=>[k,c.digest]));
  fs.writeFileSync(file,JSON.stringify({...s,phase:'CODE_REVIEW_PASSED',gates}));
  assert.equal(f.call(c.root,'native','criteria','sample',JSON.stringify({review:'tasks only',items:[]})).items,0);
  assert.equal(f.run('deliver').error,'candidate-unverified');
  assert.equal(f.git('rev-parse','HEAD'),target);
  assert.equal(f.git('status','--porcelain'),'');
});
test('refresh resumes the registered candidate after interruption without allocating a second generation',t=>{
  const f=setup(t);
  advanceMain(f);
  const registry=path.join(f.home,'run.json');
  const original=JSON.parse(fs.readFileSync(registry));
  const c=f.run('refresh-base');
  const updated=JSON.parse(fs.readFileSync(registry));
  // Reconstruct the durable state just before switching the active tree.
  const {target,source,candidate:tree,files,overlap,upstream,at}=updated.history[0];
  const old=JSON.parse(fs.readFileSync(f.file));
  const key=hash(JSON.stringify([old,source,target]));
  const {dir,treeId,gitId}=updated;
  fs.writeFileSync(registry,JSON.stringify({...original,refreshing:{key,target,tree,files,overlap,upstream,at,owner:{dir,treeId,gitId}}}));
  assert.equal(f.native('deliver').error,'refresh-pending');
  const again=f.run('refresh-base');
  assert.equal(again.root,c.root,JSON.stringify(again));
  assert.equal(again.digest,c.digest);
  assert.equal(f.run('status').history.length,1);
});
test('refresh refuses an unrelated history even if all paths are disjoint',t=>{
  const f=setup(t);
  f.git('checkout','--orphan','disjoint');
  f.git('commit','-qm','unrelated root');
  f.git('branch','-m','main','previous');
  f.git('branch','-m','main');
  assert.equal(f.run('refresh-base').error,'history-diverged');
  assert.equal(f.run('status').root,f.root);
});
test('candidate Maven gates reject old base, skipped methods and changed XML',t=>{
  const f=setup(t);
  const old=f.git('rev-parse','HEAD');
  changeFile(f,'pom.xml','<project/>');
  advanceMain(f);
  const c=f.run('refresh-base');
  assert.equal(c.action,'review-spec',JSON.stringify(c));
  const file=path.join(c.root,'openspec/changes/sample/workflow-state.json');
  const s=JSON.parse(fs.readFileSync(file));
  const native=(op,...args)=>f.call(c.root,'native',op,'sample',...args);
  const gate=gate=>native('candidate-gate',JSON.stringify({gate,digest:c.digest,evidence:'sample'}));
  s.buildEnvironment={offlineVerified:true,fingerprint:'a'.repeat(64)};
  fs.writeFileSync(file,JSON.stringify(s));
  assert.equal(gate('spec').gate,'spec');
  assert.equal(native('criteria',JSON.stringify({review:'sample',items:[]})).items,0);
  assert.equal(gate('strict').gate,'strict');
  assert.equal(gate('regression').error,'cold-regression-required');
  const xml=path.join(c.root,'target/surefire-reports/TEST-Sample.xml');
  fs.mkdirSync(path.dirname(xml),{recursive:true});
  fs.writeFileSync(xml,'<testsuite tests="1"><testcase classname="Sample" name="ok"/></testsuite>');
  const name='maven-11111111-1111-1111-1111-111111111111.json';
  const receipt=path.join(f.git('-C',c.root,'rev-parse','--absolute-git-dir'),name);
  function cold(base,skipped){
    fs.writeFileSync(receipt,JSON.stringify({full:true,environment:{mode:'cold'},base,change:'sample',source:c.digest,
      exitCode:0,unchanged:true,fingerprint:s.buildEnvironment.fingerprint,argsHash:hash(JSON.stringify(['test'])),
      lastSummary:[1,0,0,skipped],xml:[{file:xml,hash:hash(fs.readFileSync(xml))}]}));
    return native('cold-check',name);
  }
  assert.equal(cold(old,0).error,'cold-regression-required');
  assert.equal(cold(c.to,1).error,'cold-regression-required');
  assert.equal(cold(c.to,0).verified,name);
  assert.equal(gate('regression').phase,'REGRESSION_PASSED');
  fs.appendFileSync(xml,' ');
  assert.equal(gate('regression').error,'cold-regression-required');
});
test('4.7 repair is resumable and blocks unrelated edits, lost assertions and stale gates',t=>{
  const f=setup(t);
  const state=()=>JSON.parse(fs.readFileSync(f.file));
  const digest=state().digest;
  const input=(op,value)=>f.native(op,JSON.stringify(value));
  const testFile='src/test/java/p/Sample.java';
  const begin={files:[testFile],dispatch:'fix-1',reason:'missing verification'};
  const review=input('gate',{gate:'reviewB',passed:false,dispatch:'new-B',digest,evidence:'missing verification'});
  assert.equal(review.phase,'REGRESSION_PASSED',JSON.stringify(review));
  assert.equal(input('repair-begin',begin).round,1);
  assert.equal(input('repair-begin',begin).round,1);
  const file=path.join(f.root,testFile);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'class Sample { void test(){ assertTrue(true); } }');
  const close=extra=>input('repair-close',{dispatch:begin.dispatch,evidence:'non-maven check',
    digest:f.call(f.main,'desktop','sample','idle').digest,...extra});
  fs.writeFileSync(path.join(f.root,'extra.txt'),'unrelated');
  assert.equal(close().error,'repair-scope');
  fs.unlinkSync(path.join(f.root,'extra.txt'));
  const preview=input('repair-check',{dispatch:begin.dispatch});
  assert.equal(preview.reviewRequired,true,JSON.stringify(preview));
  assert.equal(preview.assertions[0].added.length,1);
  assert.equal(state().inFlight.dispatch,begin.dispatch);
  assert.equal(close().error,'assertion-review-required');
  const result=close({reviewer:'other',assertionReview:'checked assertions'});
  assert.equal(result.round,1,JSON.stringify(result));
  assert.equal(state().phase,'APPLIED');
  assert.deepEqual(state().gates,{});
  assert.equal(f.native('advance').error,'strict-required');
  assert.equal(f.run('deliver').error,'candidate-unverified');
  assert.equal(state().reviewRounds.code,1);
});
test('4.7 imports registered legacy state once and refuses Codex idle without modifying evidence',t=>{
  const f=setup(t);
  const s=JSON.parse(fs.readFileSync(f.file));
  delete s.minimumReader;
  delete s.mode;
  s.reviewRounds={code:1};
  s.deliveryPolicy='review';
  const original=JSON.stringify(s);
  fs.writeFileSync(f.file,original);
  const ledger=path.join(f.home,'candidate-0.json');
  fs.renameSync(ledger,ledger+'.legacy');
  const init=(host,mode)=>f.native('initialize',JSON.stringify({host,mode}));
  assert.equal(init('codex','idle').error,'invalid-host-mode');
  assert.equal(fs.readFileSync(f.file,'utf8'),original);
  assert.equal(init('codex','normal').mode,'normal');
  assert.equal(init('codex','normal').registered,false);
  assert.equal(fs.readFileSync(path.join(f.home,'original-state.json'),'utf8'),original);
  const saved=JSON.parse(fs.readFileSync(f.file));
  assert.equal(saved.deliveryPolicy,'review');
  assert.equal(saved.reviewRounds.code,1);
  assert.equal(saved.minimumReader,'4.7.0');
  assert.equal(f.native('advance').error,'unverified');
  assert.equal(f.native('facts').missingGates.length,4);
});
test('4.7 archived evidence cannot be invented by changing workflow-state',t=>{
  const f=setup(t);
  const file=path.join(f.home,'candidate-0.json');
  fs.renameSync(file,file+'.old');
  const facts=f.native('facts');
  assert.equal(facts.verifiedPhase,'APPLIED');
  assert.match(f.native('card','detail').markdown,/已核验 APPLIED · 断点记录 CODE_REVIEW_PASSED/);
  assert.equal(f.native('event','resume').phase,'APPLIED');
  assert.deepEqual(facts.missingGates,['strict','regression','reviewA','reviewB']);
  assert.equal(f.native('advance').error,'unverified');
  assert.equal(f.run('deliver').error,'candidate-unverified');
  assert.equal(f.run('summary').verifiedPhase,'APPLIED');
});
test('4.7 managed baseline runs only in detached tree, rechecks proof and merges with an unchanged skip',t=>{
  const f=setup(t,true);
  const copy=path.join(path.dirname(f.main),'skills/openspec-pipeline/scripts');
  fs.mkdirSync(copy,{recursive:true});
  for(const item of fs.readdirSync(scripts)) if(/\.(mjs|py)$/.test(item))
    fs.copyFileSync(path.join(scripts,item),path.join(copy,item));
  const helper=path.join(path.dirname(f.main),'skills/maven-mirror-switch/scripts/maven.py');
  fs.mkdirSync(path.dirname(helper),{recursive:true});
  fs.writeFileSync(helper,`import json,sys,pathlib
root=pathlib.Path.cwd()
assert root.name=='sample' or root.name.startswith('.baseline-')
if sys.argv[1]=='auto':
    print(json.dumps(dict(exitCode=0,offlineVerified=True,fingerprint='a'*64,portableFingerprint='b'*64)))
else:
    assert sys.argv[-1]=='test'
    p=root/'target/surefire-reports/TEST-suite.xml'
    p.parent.mkdir(parents=True,exist_ok=True)
    p.write_text('<testsuite tests="2" skipped="1"><testcase classname="p.Api" name="ok"/><testcase classname="p.Old" name="skip"><skipped/></testcase></testsuite>')
    print(json.dumps(dict(exitCode=0,fingerprint='a'*64,commandDigest='cmd',elapsedMs=20,lastSummary=[2,0,0,1])))
`);
  const run=(op,...args)=>{
    const p=spawnSync(process.execPath,[path.join(copy,'native.mjs'),op,'sample',...args],{cwd:f.root,encoding:'utf8'});
    assert.ok(p.stdout,p.stderr);
    return JSON.parse(p.stdout);
  };
  const state=JSON.parse(fs.readFileSync(f.file));
  state.behaviors={one:{files:['src/test/java/p/Api.java'],tasks:['1.1'],fixture:'local',risk:'ordinary',
    tests:[{method:'Api#ok',rows:1,scenarios:['S1']}]}};
  fs.writeFileSync(f.file,JSON.stringify(state));
  const gate=g=>run('gate',JSON.stringify({gate:g,digest:state.digest,dispatch:g,passed:true,evidence:'reviewed'}));
  assert.equal(gate('strict').phase,'APPLIED');
  assert.equal(run('maven-init').offlineVerified,true);
  const build=run('maven-brief','--intent=regression','test');
  assert.deepEqual(build.verification.issues,[]);
  assert.equal(run('cold-check',build.receipt).error,'cold-regression-required');
  const proof=run('baseline',JSON.stringify({receipt:build.receipt,scopeReview:'Api only',isolated:true,affected:[]}));
  assert.equal(proof.type,'baseline-diff',JSON.stringify(proof));
  assert.equal(proof.result.skipped.length,1);
  assert.equal(proof.cleanup,'cleaned');
  assert.equal(gate('regression').phase,'REGRESSION_PASSED');
  assert.equal(gate('reviewA').phase,'REGRESSION_PASSED');
  assert.equal(gate('reviewB').phase,'CODE_REVIEW_PASSED');
  assert.equal(run('advance').phase,'CODE_REVIEW_PASSED');
  assert.equal(fs.existsSync(path.join(f.main,'target')),false);
  const result=f.run('deliver');
  assert.equal(result.deliveryStatus,'MERGED',JSON.stringify(result));
  assert.equal(result.cleanupStatus,'CLEANED');
  assert.equal(f.run('report').report.regression,'baseline-diff');
});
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
