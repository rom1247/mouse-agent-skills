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

function reviewed(t) {
  const f=fixture(t);
  const dir='openspec/changes/sample';
  const source=path.join(f.main,dir);
  fs.mkdirSync(path.join(source,'specs/total'),{recursive:true});
  for (const [file,text] of Object.entries({
    'explore.md':'Approved: compute totals.',
    'proposal.md':'## Why\n\nWe need to compute totals.\n\n## What Changes\n\n- Add totals',
    'design.md':'Add the input numbers.',
    'tasks.md':'- [ ] 1.1 Calculate total',
    'specs/total/spec.md':'## ADDED Requirements\n\n### Requirement: Total\nThe system SHALL compute the total.\n\n#### Scenario: Addition\n- **WHEN** numbers are provided\n- **THEN** the total is returned\n'
  })) fs.writeFileSync(path.join(source,file),text);
  const command=(op,...args)=>f.run(op==='bind'?f.work:f.main,'pre-apply',op,'sample',...args);
  const {digest,error}=command('snapshot');
  assert.equal(error,undefined);
  const seal=()=>command('seal',digest,'1');
  const link=()=>{
    f.git('-C',f.main,'worktree','add','-q','-b',f.state.worktreeBranch,f.work);
    fs.mkdirSync(f.dir,{recursive:true});
    for (const file of fs.readdirSync(source,{recursive:true})) {
      if (file==='workflow-state.json') continue;
      const src=path.join(source,file),dst=path.join(f.dir,file);
      if (fs.statSync(src).isDirectory()) fs.mkdirSync(dst,{recursive:true});
      else fs.copyFileSync(src,dst);
    }
  };
  return {...f,source,command,seal,link};
}

test('reviewed primary documents resume directly after verified transfer',t=>{
  const f=reviewed(t);
  fs.writeFileSync(path.join(f.main,'file'),'unrelated');
  assert.equal(f.seal().phase,'REVIEW_PASSED');
  assert.equal(f.seal().error,'checkpoint-conflict');
  assert.equal(f.inspect('idle').preApply,true);
  f.link();
  assert.equal(f.inspect('idle').action,'bind-pre-apply');
  const target=path.join(f.dir,'design.md');
  fs.writeFileSync(target,'bad copy');
  assert.equal(f.command('bind','idle').error,'sync-required');
  fs.copyFileSync(path.join(f.source,'design.md'),target);
  assert.equal(f.command('bind','idle','--no-merge').action,'apply');
  assert.equal(f.inspect('normal').requireDelivery,true);
  assert.equal(f.inspect('normal').action,'apply');
  assert.equal(fs.existsSync(path.join(f.source,'workflow-state.json')),false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir,'workflow-state.json'))).reviewRounds.artifacts,1);
  fs.appendFileSync(target,' changed');
  assert.equal(f.inspect('normal').action,'revalidate');
});

test('review is bound to the exact snapshot, changed documents route to review',t=>{
  const f=reviewed(t);
  const design=path.join(f.source,'design.md');
  const original=fs.readFileSync(design);
  fs.appendFileSync(design,' changed');
  assert.equal(f.seal().error,'review-outdated');
  fs.writeFileSync(design,original);
  f.seal();
  fs.appendFileSync(design,' changed');
  f.link();
  const out=f.command('bind','normal');
  assert.equal(out.action,'review-spec');
  assert.deepEqual(out.changed,['openspec/changes/sample/design.md']);
  assert.equal(f.inspect('normal').phase,'ARTIFACTS_READY');
});

test('missing artifacts require planning and checked tasks block transfer',t=>{
  const f=reviewed(t);
  f.seal();
  fs.unlinkSync(path.join(f.source,'proposal.md'));
  f.link();
  const tasks=path.join(f.dir,'tasks.md');
  fs.writeFileSync(tasks,'- [x] 1.1 done');
  assert.equal(f.command('bind','normal').error,'already-applying');
  fs.copyFileSync(path.join(f.source,'tasks.md'),tasks);
  assert.equal(f.command('bind','normal').action,'plan');
});

test('committing only reviewed documents preserves the optional confirmation point',t=>{
  const f=reviewed(t);
  f.seal();
  f.git('-C',f.main,'add','openspec',':(exclude)openspec/changes/sample/workflow-state.json');
  f.git('-C',f.main,'-c','user.name=test','-c','user.email=test@example.com','commit','-qm','docs');
  f.link();
  const out=f.command('bind','normal','--pause-after-spec');
  assert.equal(out.reuse,true);
  assert.equal(out.action,'await-confirmation');
});

test('code baseline changes require review even with identical documents',t=>{
  const f=reviewed(t);
  f.seal();
  fs.writeFileSync(path.join(f.main,'file'),'new implementation');
  f.git('-C',f.main,'-c','user.name=test','-c','user.email=test@example.com','commit','-qam','code');
  f.link();
  const out=f.command('bind','normal');
  assert.equal(out.baseChanged,true);
  assert.equal(out.action,'review-spec');
});

test('invalid strict validation or missing decisions cannot create a checkpoint',t=>{
  const f=reviewed(t);
  fs.writeFileSync(path.join(f.source,'specs/total/spec.md'),'not a delta');
  assert.equal(f.command('snapshot').error,'spec-invalid');
  fs.unlinkSync(path.join(f.source,'explore.md'));
  assert.equal(f.command('snapshot').error,'missing-artifacts');
  assert.equal(fs.existsSync(path.join(f.source,'workflow-state.json')),false);
});

test('Maven preflight persists policy and receipts without advancing a batch', t=>{
  const f=fixture(t);
  f.create();
  fs.writeFileSync(path.join(f.work,'.gitignore'),'target/');
  fs.writeFileSync(path.join(f.work,'pom.xml'),'<project/>');
  const scriptsCopy=path.join(f.main,'skills/openspec-pipeline/scripts');
  fs.cpSync(scripts,scriptsCopy,{recursive:true});
  const helper=path.join(f.main,'skills/maven-mirror-switch/scripts/maven.py');
  fs.mkdirSync(path.dirname(helper),{recursive:true});
  fs.writeFileSync(helper,`import json,sys,pathlib
if sys.argv[1]=='auto':
    assert '--skip-git' in sys.argv
    print(json.dumps(dict(exitCode=0, offlineVerified=True, fingerprint='a'*64, skipGit=True)))
else:
    assert sys.argv[1:]==['run','--expected','a'*64,'--skip-git','--','test','-Dtest=A']
    p=pathlib.Path('target/surefire-reports/TEST-A.xml')
    p.parent.mkdir(parents=True,exist_ok=True)
    print('large build log',file=sys.stderr)
    if p.exists():
        p.write_text('<testsuite tests="1"/>')
        print(json.dumps(dict(exitCode=0,reason='ok',fingerprint='a'*64,lastSummary=[1,0,0,0])))
        sys.exit(0)
    p.write_text('<testsuite/>')
    print(json.dumps(dict(exitCode=1,reason='build')))
    sys.exit(1)
`);
  const run=(op,...args)=>{
    const r=spawnSync(process.execPath,[path.join(scriptsCopy,'native.mjs'),op,'sample',...args],
      {cwd:f.work,encoding:'utf8'});
    return [r.status,JSON.parse(r.stdout)];
  };
  assert.equal(run('maven','test')[1].error,'maven-preflight-required');
  assert.equal(run('maven-init','--skip-git')[0],0);
  const [code,result]=run('maven','test','-Dtest=A');
  assert.equal(code,1);
  assert.equal(JSON.parse(fs.readFileSync(result.receipt)).xml.length,1);
  assert.match(fs.readFileSync(result.output,'utf8'),/large build log/);
  const check=(r,args='-Dtest=A')=>run('maven-check',path.basename(r.receipt),'test',args)[1].candidate;
  assert.equal(check(result),false);
  const [,good]=run('maven','test','-Dtest=A');
  assert.equal(check(good),true);
  assert.equal(check(good,'-Dtest=B'),false);
  fs.writeFileSync(path.join(f.work,'file'),'changed');
  assert.equal(check(good),false);
  fs.writeFileSync(path.join(f.work,'file'),'before');
  fs.writeFileSync(path.join(f.work,'target/surefire-reports/TEST-A.xml'),'replaced');
  assert.equal(check(good),false);
  fs.writeFileSync(helper,'raise SystemExit(2)');
  assert.equal(run('maven-init')[0],1);
  const checkpoint=JSON.parse(fs.readFileSync(path.join(f.dir,'workflow-state.json')));
  assert.equal(checkpoint.buildEnvironment.offlineVerified,false);
  assert.deepEqual(checkpoint.completedBatches,[]);
});
test('one dispatch spans two checkpoints, interruption preserves notes, only reviewed work advances',t=>{
  const f=fixture(t);
  f.create();
  const tasks=path.join(f.dir,'tasks.md');
  const run=(op,...args)=>f.run(f.work,'native',op,'sample',...args);
  fs.writeFileSync(tasks,'- [ ] 1.1 Foo\n- [ ] 2.1 Bar');
  Object.assign(f.state,{phase:'REVIEW_PASSED',mode:'idle',digest:f.inspect('idle').digest,
    batches:{B1:['1.1'],B2:['2.1']},reviewRounds:{artifacts:1}});
  f.save();
  assert.equal(run('begin','B1,B1').error,'batch-unavailable');
  assert.deepEqual(run('begin','B1,B2').tasks,['1.1','2.1']);
  assert.equal(run('begin','B1').error,'not-ready');
  fs.writeFileSync(tasks,'- [x] 1.1 Foo\n- [ ] 2.1 Bar');
  assert.equal(run('note','B1','API and test A').accepted,false);
  const paused=f.inspect('idle');
  assert.equal(paused.action,'reconcile');
  assert.deepEqual(paused.completedBatches,[]);
  assert.equal(run('facts').pendingNotes[0].group,'B1');
  assert.equal(run('checkpoint',paused.digest).error,'incomplete-work');
  fs.writeFileSync(tasks,'- [x] 1.1 Foo\n- [x] 2.1 Bar');
  run('note','B2','test B');
  assert.equal(run('checkpoint',paused.digest).error,'review-outdated');
  assert.deepEqual(run('checkpoint',f.inspect('idle').digest).accepted,['B1','B2']);
  assert.equal(run('facts').lastDispatch.notes.length,2);
  assert.equal(f.inspect('idle').action,'resume-batches');
  assert.equal(run('begin','B1').error,'batch-unavailable');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir,'workflow-state.json'))).reviewRounds.artifacts,1);
});

test('facts shows dirty main, overlapping and unlisted files and true index together',t=>{
  const f=fixture(t);
  f.create();
  fs.writeFileSync(path.join(f.main,'file'),'dirty');
  fs.writeFileSync(path.join(f.work,'file'),'mine');
  fs.writeFileSync(path.join(f.work,'extra.md'),'extra');
  f.state.deliveryFiles=['file','missing'];
  f.save();
  const facts=f.run(f.work,'native','facts','sample');
  assert.deepEqual(facts.overlap,['file']);
  assert.deepEqual(facts.unlisted,['extra.md']);
  assert.deepEqual(facts.missing,['missing']);
  assert.equal(facts.mainDirtyCount,1);
  assert.equal(facts.staged,0);
  assert.equal(facts.recordedStep,null);
  assert.equal(f.git('-C',f.work,'diff','--cached','--name-only'),'');
});

test('legacy 44-task plan can defer a partially checked group, run independent work, then resume',t=>{
  const f=fixture(t);
  f.create();
  const state=path.join(f.dir,'workflow-state.json');
  const tasks=path.join(f.dir,'tasks.md');
  const run=(op,...args)=>f.run(f.work,'native',op,'sample',...args);
  const setBlocked=ids=>{
    const s=JSON.parse(fs.readFileSync(state));
    fs.writeFileSync(state,JSON.stringify({...s,envBlockedTasks:ids}));
  };
  const digest=()=>f.inspect('idle').digest;
  const ids=Array.from({length:44},(_,i)=>String(i+1));
  const check=done=>fs.writeFileSync(tasks,ids.map(id=>'- ['+(done.includes(id)?'x':' ')+'] '+id+' task').join('\n'));
  check(ids.slice(0,6));
  Object.assign(f.state,{phase:'APPLYING',mode:'idle',digest:digest(),completedBatches:['B1','B2'],
    batches:{B1:ids.slice(0,4),B2:ids.slice(4,6),B3:ids.slice(6,11),B4:ids.slice(11,15),B5:['16'],B6:ids.slice(16)}});
  f.save();
  run('begin','B3,B4');
  check(ids.slice(0,12));
  run('note','B3','cache A green');
  setBlocked(['13']);
  assert.equal(run('checkpoint',digest()).error,'environment-blocked');
  assert.deepEqual(run('checkpoint',digest(),'defer'),{accepted:['B3'],deferred:['B4'],remaining:33});
  assert.equal(run('begin','B4').error,'batch-unavailable');
  run('begin','B5');
  check([...ids.slice(0,12),'16']);
  run('note','B5','B5 green');
  setBlocked(['13','16']);
  assert.equal(run('checkpoint',digest()).error,'environment-blocked');
  setBlocked(['13']);
  assert.deepEqual(run('checkpoint',digest()).accepted,['B5']);
  setBlocked([]);
  assert.deepEqual(run('begin','B4').resuming[0].checked,['12']);
  check(ids.slice(0,16));
  run('note','B4','new receipt');
  assert.equal(run('checkpoint',digest()).remaining,28);
  assert.deepEqual(run('facts').deferredGroups,{});
  assert.deepEqual(f.inspect('idle').completedBatches,['B1','B2','B3','B5','B4']);
});
