import {exclusive,owned,checkState,merging,merged,inventory,recordBuild,stat,regular,load,home} from './runs.mjs';
import {deliveryCheck} from './delivery-check.mjs';
import {candidateGate,checkCandidate,advance} from './candidate-evidence.mjs';
import {diagnostics,environmentRisks} from './diagnostics.mjs';
import {baseline} from './baseline.mjs';
import {repair} from './repair.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {card} from './progress.mjs';
import {inspect,fingerprint} from './desktop.mjs';
import {git,refuse,Refusal,databasePath,hash} from './workspace.mjs';
import {withDeliveryLock} from './delivery.mjs';
import {work,checklist,scope,facts} from './work.mjs';
import {prepare,prove,requireEvidence} from './acceptance.mjs';
import {schedule} from './schedule.mjs';
import {publish} from './context.mjs';
import {metrics} from './metrics.mjs';
import {setup,embedded,guidance} from './setup.mjs';
import {impact,validateMap} from './behavior.mjs';
import {cleanupEnvironment,environment,maven} from './maven.mjs';

function save(file,value) {
  const tmp=file+'.'+randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  fs.renameSync(tmp,file);
}
const lines=str=>str.split('\0').filter(Boolean);
function deliver(s,dir,file) {
  const check=inspect(s.changeName,s.mode??'normal');
  const files=s.deliveryFiles;
  const tasks=checklist(dir);
  const accepted=new Set(s.completedBatches.flatMap(id=>s.batches?.[id]??[]));
  if([...tasks].some(([id,checked])=>!checked||!accepted.has(id))) refuse('unverified');
  requireEvidence(s,dir,path.dirname(databasePath()));
  const recovery=check.action==='recover-delivery';
  if(s.runId) checkCandidate(load(s.runId),s,dir,recovery);
  if(!s.mainBranch||!s.baseSha||s.inFlight||(!recovery&&check.action!=='delivery-checks')||check.root!==fs.realpathSync('.')||
     !s.digest||s.digest!==(recovery?s.deliveryCheckpoint.digest:check.digest)||s.envBlockedTasks?.length!==0||s.blocker||
     Object.keys(s.deferredGroups??{}).length||
     !['strict','regression','reviewA','reviewB'].every(k=>s.gates?.[k]===s.digest)) refuse('unverified');
  const root=path.dirname(databasePath());
  if(!s.runId&&(fs.existsSync('test-environment.json')||s.behaviors)){
    const proof=s.coldReceipt;
    if(!/^maven-[a-f0-9-]{36}\.json$/.test(proof?.name)||proof.digest!==s.digest||
       proof.map!==hash(JSON.stringify(s.behaviors??{}))) refuse('cold-regression-required');
    const receipt=path.join(root,proof.name);
    if(!fs.lstatSync(receipt,{throwIfNoEntry:false})?.isFile()||hash(fs.readFileSync(receipt))!==proof.hash)
      refuse('cold-receipt-changed');
    if(!recovery&&!maven('maven-check',[proof.name,'test'],s,dir).candidate) refuse('cold-regression-required');
  }
  cleanupEnvironment(root);
  if(!Array.isArray(files)||!files.length||!files.includes(dir+'pipeline-report.md')||
     files.some(f=>typeof f!=='string'||!f||/[:\\\0\r\n]/.test(f)||f.startsWith('/')||
       f.split('/').some(p=>!p||/^(\.{1,2}|\.git|workflow-state\.json|\.env.*|settings\.xml|maven\.config)$/i.test(p))||
       s.localConfig?.includes(f))) refuse('scope');
  for(const f of files) {
    let target='.';
    for(const part of f.split('/')) {
      target=path.join(target,part);
      if(fs.lstatSync(target,{throwIfNoEntry:false})?.isSymbolicLink()) refuse('linked-path');
    }
  }
  const main=fs.realpathSync(git('worktree','list','--porcelain','-z').split('\0')[0].slice(9));
  const safe=()=>deliveryCheck(main,s).deliveryStatus==='PENDING';
  if(!safe()) refuse('main-changed');
  if(recovery){
    const {tree,step,commit}=s.deliveryCheckpoint;
    const staged=step==='prepared';
    const actual=lines(git('diff','--no-renames','--name-only','-z',s.baseSha,...(staged?[]:['HEAD']),'--'));
    if(actual.length!==files.length||actual.some(f=>!files.includes(f))||
       lines(git('ls-files','--others','--exclude-standard','-z')).some(f=>f!==file&&!s.localConfig?.includes(f))||
       git('diff','--name-only')||git('write-tree').trim()!==tree) refuse('checkpoint-mismatch');
    if(!staged) {
      if(git('show','-s','--format=%P %T','HEAD').trim()!==s.baseSha+' '+tree) refuse('commit-mismatch');
      return finish(s,main,file,commit);
    }
    return commitPrepared(s,main,file,tree);
  }
  const {unlisted,missing}=scope(s,file);
  if(unlisted.length||missing.length) refuse('scope');
  const signature=f=>fs.existsSync(f)?hash(fs.readFileSync(f)):null;
  const signatures=files.map(signature);
  if(fingerprint('.',dir)!==s.digest) refuse('workspace-changed');
  git('--literal-pathspecs','add','--',...files);
  if(files.some((f,i)=>signature(f)!==signatures[i])) refuse('workspace-changed');
  const staged=lines(git('diff','--cached','--no-renames','--name-only','-z'));
  if(staged.length!==files.length||staged.some(f=>!files.includes(f))||git('diff','--name-only','-z'))
    refuse('staging-mismatch');
  const tree=git('write-tree').trim();
  s.deliveryCheckpoint={step:'prepared',tree,digest:s.digest};
  save(file,s);
  return commitPrepared(s,main,file,tree);
}

function commitPrepared(s,main,file,tree) {
  if(deliveryCheck(main,s).deliveryStatus!=='PENDING'||git('write-tree').trim()!==tree||git('rev-parse','HEAD').trim()!==s.baseSha) refuse('main-changed');
  git('commit','-m','OpenSpec: '+s.changeName);
  const commit=git('rev-parse','HEAD').trim();
  if(git('show','-s','--format=%P %T',commit).trim()!==s.baseSha+' '+tree||
     git('branch','--show-current').trim()!==s.worktreeBranch||git('diff','HEAD','--name-only'))
    refuse('commit-mismatch');
  s.deliveryCheckpoint={step:'committed',tree,commit,digest:s.digest};
  save(file,s);
  return finish(s,main,file,commit);
}

function finish(s,main,file,commit) {
  const live=deliveryCheck(main,s);
  if(live.deliveryStatus!=='PENDING') refuse('main-changed');
  merging(s,commit);
  if(!live.alreadyAdvanced) git('-C',main,'merge','--ff-only','--no-overwrite-ignore',commit);
  if(git('-C',main,'rev-parse','HEAD').trim()!==commit||
    git('-C',main,'branch','--show-current').trim()!==s.mainBranch) refuse('merge-mismatch');
  Object.assign(s,{phase:'COMPLETED',executionStatus:'FINISHED',mergedCommit:commit,deliveryStatus:'MERGED',deliveryBlockers:[],observedAt:Date.now()});
  s.deliveryCheckpoint.step='verified';
  save(file,s);
  merged(s,file);
  let index;
  try { index=publish(s); } catch { index={warning:'index-rebuild-needed'}; }
  return {delivery:'merged',commit,index};
}

function main(op,name,arg,...extra) {
  const build=['verify-behavior','maven-init','maven','maven-brief','maven-detail','maven-check'].includes(op);
  const dispatch=['begin','note','checkpoint'].includes(op);
  if(process.env.PIPELINE_RUNNING||!/^[a-zA-Z0-9][\w-]*$/.test(name??'')||(!build&&!dispatch&&op!=='metrics'&&extra.length)) refuse('usage');
  const dir='openspec/changes/'+name+'/',file=dir+'workflow-state.json';
  const db=databasePath();
  if(fs.existsSync(db)||fs.realpathSync(file)!==path.resolve(file)) refuse('wrong-workspace');
  const raw=fs.readFileSync(file,'utf8');
  const s=JSON.parse(raw.replace(/^\uFEFF/,''));
  if(s.generation&&!stat(path.join(path.dirname(db),'native-owner'))) refuse('ownership-mismatch');
  if(s.changeName!==name||s.worktreeBranch!==(s.generation?load(s.runId).branch:'pipeline/'+name)||git('branch','--show-current').trim()!==s.worktreeBranch)
    refuse('workspace-mismatch');
  if(op==='initialize'){
    if(!s.runId||!stat(path.join(path.dirname(db),'native-owner'))||s.deliveryCheckpoint||!arg) refuse('invalid-phase');
    const input=JSON.parse((arg==='-'?fs.readFileSync(0,'utf8'):arg).replace(/^\uFEFF/,''));
    if(!['normal','idle'].includes(input.mode)||!['zcode','codex','unknown'].includes(input.host)||
      input.mode==='idle'&&input.host!=='zcode'||s.mode&&s.mode!==input.mode) refuse('invalid-host-mode');
    if(!s.minimumReader){
      const snapshot=path.join(home(s.runId),'original-state.json');
      if(!stat(snapshot)) fs.writeFileSync(snapshot,raw,{flag:'wx',mode:0o600});
    }
    s.mode=input.mode;
    s.modeSource=input.host;
    s.minimumReader='4.7.0';
    if(s.phase==='INIT') s.startedAt??=Date.now();
    if(input.noMerge===true) s.deliveryPolicy='review';
    if(input.fixedBase===true) s.fixedBase=true;
    const id=input.session??process.env.PIPELINE_ZCODE_SESSION_ID??process.env.ZCODE_SESSION_ID;
    const usage=id?metrics({...s,requireOverlap:true},[id]):null;
    if(usage?.totals) s.hostSessionIds=[...new Set([...(s.hostSessionIds??[]),id])];
    if(fs.readFileSync(file,'utf8')!==raw) refuse('state-changed');
    save(file,s);
    return {mode:s.mode,host:s.modeSource,registered:Boolean(usage?.totals),reason:usage?.reason??(!id?'no-confirmed-session':undefined)};
  }
  if(['candidate-gate','gate','advance','repair-begin','repair-check','repair-close','baseline'].includes(op)){
    if(!s.runId||!stat(path.join(path.dirname(db),'native-owner'))||op!=='advance'&&!arg) refuse('invalid-phase');
    const input=op==='advance'?{}:JSON.parse((arg==='-'?fs.readFileSync(0,'utf8'):arg).replace(/^\uFEFF/,''));
    const result=op==='advance'?advance(s,dir):op.startsWith('repair-')?repair(op,s,dir,input):
      op==='baseline'?baseline(s,dir,input):candidateGate(s,dir,input);
    if(op==='repair-check') return result;
    s.minimumReader='4.7.0';
    if(fs.readFileSync(file,'utf8')!==raw) refuse('state-changed');
    save(file,s);
    return result;
  }
  if(op==='environment'){
    if(['prepare','recover'].includes(arg)&&['COMPLETED','ABORTED','SPEC_PAUSED'].includes(s.phase)) refuse('inactive-change');
    return environment(arg);
  }
  if(op==='impact') return impact(s);
  if(['setup','check-setup','behaviors','cold-check','criteria','prove','schedule','session','ruling'].includes(op)){
    if(s.phase==='COMPLETED'||!arg||extra.length||fs.realpathSync(s.worktreePath)!==fs.realpathSync('.')) refuse('invalid-update');
    const input=()=>JSON.parse((arg==='-'?fs.readFileSync(0,'utf8'):arg).replace(/^\uFEFF/,''));
    let result;
    if(op==='setup'||op==='check-setup'){
      result=setup(s,dir,arg==='tasks'?embedded(dir):input());
      if(op==='check-setup') return result;
    }
    if(op==='behaviors'){
      if(s.inFlight||s.deliveryCheckpoint) refuse('frozen-map');
      s.behaviors=validateMap(s,input());
      result={registered:Object.keys(s.behaviors)};
    }
    if(op==='cold-check'){
      if(s.inFlight||s.deliveryCheckpoint) refuse('invalid-phase');
      const valid=maven('maven-check',[arg,'test'],s,dir);
      if(!valid.candidate) refuse('cold-regression-required');
      const raw=fs.readFileSync(valid.receipt);
      const r=JSON.parse(raw);
      const map=hash(JSON.stringify(s.behaviors??{}));
      if(!r.full||r.environment?.mode!=='cold'||r.change!==name||r.base!==s.baseSha||
        s.behaviors&&r.verification?.digest!==map) refuse('cold-regression-required');
      s.coldReceipt={name:arg,digest:r.source,map,hash:hash(raw)};
      result={verified:arg};
    }
    if(op==='criteria') result=prepare(s,dir,input());
    if(op==='prove') result=prove(s,dir,path.dirname(db),input());
    if(op==='schedule'){
      if(s.inFlight) refuse('reconcile-first');
      s.routing=input();
      result={plans:schedule(s,s.routing)};
    }
    if(op==='session'){
      const usage=metrics({...s,requireOverlap:Boolean(s.runId)},[arg]);
      if(usage.source==='unavailable') return usage;
      s.hostSessionIds=[...new Set([...(s.hostSessionIds??[]),arg])];
      result={registered:s.hostSessionIds.length};
    }
    if(op==='ruling'){
      const {receipt,reason,retest}=input();
      const builds=facts(s,file,path.dirname(db)).builds;
      if(!builds.exceptions.some(x=>x.name===receipt)||typeof reason!=='string'||!reason.trim()||
         !builds.passedReceipts.includes(retest)) refuse('invalid-ruling');
      (s.buildRulings??={})[receipt]={reason,retest};
      if(!facts(s,file,path.dirname(db)).builds.exceptions.find(x=>x.name===receipt)?.resolved) refuse('invalid-retest');
      result={recorded:receipt};
    }
    if(fs.readFileSync(file,'utf8')!==raw) refuse('state-changed');
    save(file,s);
    return result;
  }
  if(op==='metrics') return metrics({...s,requireOverlap:Boolean(s.runId)},arg?[arg,...extra]:s.hostSessionIds??[]);
  if(op==='facts'&&arg===undefined){
    const result=facts(s,file,path.dirname(db));
    return {...result,...diagnostics('.',s,result,fingerprint('.',dir))};
  }
  if(dispatch) return work(op,arg===undefined?[]:[arg,...extra],s,dir,path.dirname(db),()=>{
    if(fs.readFileSync(file,'utf8')!==raw) refuse('state-changed');
    const {deliveryStatus,deliveryBlockers}=inspect(name,s.mode??'normal');
    Object.assign(s,{deliveryStatus,deliveryBlockers,observedAt:Date.now()});
    s.updatedAt=Date.now();
    save(file,s);
  });
  if(build) {
    if(s.runId&&['verify-behavior','maven','maven-brief'].includes(op)&&environmentRisks('.').length)
      refuse('shared-service');
    const host=process.env.PIPELINE_ZCODE_SESSION_ID??process.env.ZCODE_SESSION_ID;
    if(op==='maven-init'&&host&&s.mode==='idle'&&metrics({...s,requireOverlap:Boolean(s.runId)},[host]).totals)
      s.hostSessionIds=[...new Set([...(s.hostSessionIds??[]),host])];
    let snapshot=fs.readFileSync(file,'utf8');
    return maven(op,arg===undefined?[]:[arg,...extra],s,dir,()=>{
      if(fs.readFileSync(file,'utf8')!==snapshot) refuse('state-changed');
      save(file,s);
      snapshot=JSON.stringify(s,null,2)+'\n';
    });
  }
  if(['card','event'].includes(op)) {
    const list=fs.existsSync(dir+'tasks.md')?fs.readFileSync(dir+'tasks.md','utf8'):'';
    const boxes=[...list.matchAll(/^\s*[-*+]\s+\[([ xX])\]\s+([\d.]+)/gm)];
    const done=new Set((s.completedBatches??[]).flatMap(id=>s.batches?.[id]??[]));
    const completed=boxes.filter(m=>m[1]!==' '&&done.has(m[2])).map(m=>m[2]);
    const now=Date.now();
    const live=deliveryCheck(fs.realpathSync(git('worktree','list','--porcelain','-z').split('\0')[0].slice(9)),s,
      s.deliveryPolicy==='review'||s.requireDelivery||s.delivery?.authorized===false);
    const verified=s.runId?diagnostics('.',s,live,fingerprint('.',dir)):null;
    const phase=verified?.verifiedPhase??s.phase;
    const stage=({INIT:'plan',ARTIFACTS_READY:'specReview',SPEC_PAUSED:'specReview',REVIEW_PASSED:'work',
      APPLYING:'work',APPLIED:'regression',REGRESSION_PASSED:'reviewA',CODE_REVIEW_PASSED:'deliver',COMPLETED:'complete'})[phase]??'work';
    const state=live.runStatus==='COMPLETED'?'done':live.runStatus==='RUNNING'?'running':'paused';
    const data={change:name,stage,state,completed,total:boxes.length,started:s.startedAt,updated:s.updatedAt??now,
      reason:s.stopReason,commit:s.mergedCommit,delivery:s.mergedCommit?'merged':live.deliveryStatus==='HELD'?'review':undefined,
      active:{task:s.inFlight?.tasks?.[0]}};
    const common=git('rev-parse','--path-format=absolute','--git-common-dir').trim();
    const log=path.join(common,'pipeline-'+name+'.jsonl');
    if(op==='event') {
      if(!/^(start|batch|stage|decision|test|pause|resume|finish)$/.test(arg??'')) refuse('event-type');
      if(['pause','finish'].includes(arg)) cleanupEnvironment(path.dirname(db));
      const record={at:now,kind:arg,mode:s.mode,phase,recordedPhase:s.phase,status:s.executionStatus,accepted:completed.length,
        total:boxes.length,checked:boxes.filter(m=>m[1]!==' ').length,base:s.baseSha,runId:s.runId,version:'4.7.0',runStatus:live.runStatus,deliveryStatus:live.deliveryStatus};
      for(const k of ['elapsedMs','passed','failed','baseline','inputTokens','outputTokens','mavenMs','mavenRuns'])
        if(Number.isSafeInteger(s.metrics?.[k])&&s.metrics[k]>=0) record[k]=s.metrics[k];
      if(s.runId&&arg==='finish'&&stat(log)&&regular(log).toString().split(/\r?\n/).filter(Boolean).some(line=>{
        const e=JSON.parse(line);
        return e.runId===s.runId&&e.kind==='finish';
      })) return {log,...record,repeated:true};
      fs.appendFileSync(log,JSON.stringify(record)+'\n');
      return {log,...record};
    }
    if(arg&&!['brief','standard','detail'].includes(arg)) refuse('usage');
    const summary=card(data,[],now).split('| 输入 |')[0].trim();
    const counts='已勾选 '+boxes.filter(m=>m[1]!==' ').length+' / '+boxes.length+' · 已验批次 '+s.completedBatches.length;
    const metrics=s.metrics??{};
    const tests=['passed','failed','baseline'].every(k=>Number.isSafeInteger(metrics[k]))?
      '最近测试 · 通过 '+metrics.passed+' · 失败 '+metrics.failed+'（存量 '+metrics.baseline+'）':'';
    const env=s.buildEnvironment;
    const buildInfo=env&&arg!=='brief'?`Maven ${env.mavenVersion??'?'} · JDK ${env.javaVersion??'?'} · ${env.configMode??'待核实'} · Nexus ${env.nexusReachable==null?'未探测':env.nexusReachable?'可达':'未通过'} · ${env.executionMode} · ${env.reason}`:'';
    return {markdown:[arg==='brief'?summary.split('\n').slice(0,4).join('\n'):summary,counts,
      '运行 '+live.runStatus+' · 交付 '+live.deliveryStatus,
      verified?'已核验 '+phase+' · 断点记录 '+s.phase:'',
      ...(verified?.blockers??[]).filter(b=>!live.deliveryBlockers.some(x=>x.code===b.code)).map(b=>b.code),
      ...live.deliveryBlockers.map(b=>b.code+' '+(b.count??b.expected??'')),
      ...(arg==='detail'?live.nextSteps:[]),buildInfo,tests,
      arg==='detail'?'本地断点 · '+s.phase+' · '+(s.mode==='idle'?'闲时':'普通'):''].filter(Boolean).join('\n\n')};
  }
  if(op==='deliver'&&!arg) return withDeliveryLock(()=>{
    if(fs.readFileSync(file,'utf8')!==raw) refuse('state-changed');
    return deliver(s,dir,file);
  });
  refuse('usage');
}
function guarded(op,name,...args){
  if(!/^[a-zA-Z0-9][\w-]*$/.test(name??'')||['facts','metrics','card','impact','maven-detail','maven-check'].includes(op))
    return main(op,name,...args);
  const owner=path.join(path.dirname(databasePath()),'native-owner');
  if(!stat(owner)) return main(op,name,...args);
  return exclusive(regular(owner).toString(),r=>{
    if(r.root!==fs.realpathSync('.')||name!==r.name) refuse('run-mismatch');
    if(r.refreshing) refuse('refresh-pending');
    owned(r);
    const file=path.join('openspec','changes',name,'workflow-state.json');
    checkState(r,JSON.parse(regular(file).toString().replace(/^\uFEFF/,'')));
    if(r.step!=='created'&&!(op==='event'&&args[0]==='finish')&&!(op==='environment'&&['status','cleanup'].includes(args[0]))) refuse('run-frozen');
    const before=['maven','maven-init','maven-brief','verify-behavior'].includes(op)?inventory(r.root):null;
    try{return main(op,name,...args);}
    finally{if(before) recordBuild(r,before);}
  });
}
try { console.log(JSON.stringify(guarded(...process.argv.slice(2)))); }
catch(e) {
  const error=e instanceof Refusal?e.message:e instanceof SyntaxError?'invalid-json':'native-failed';
  console.log(JSON.stringify({error,...guidance(process.argv[2],error)}));
  process.exitCode=1;
}
