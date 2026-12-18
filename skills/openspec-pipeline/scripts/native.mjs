import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {card} from './progress.mjs';
import {inspect,fingerprint} from './desktop.mjs';
import {git,refuse,Refusal,databasePath,hash} from './workspace.mjs';
import {withDeliveryLock} from './delivery.mjs';

function save(file,value) {
  const tmp=file+'.'+randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  fs.renameSync(tmp,file);
}
const lines=str=>str.split('\0').filter(Boolean);
function deliver(s,dir,file) {
  const check=inspect(s.changeName,s.mode??'normal');
  const files=s.deliveryFiles;
  const tasks=fs.readFileSync(dir+'tasks.md','utf8');
  const ids=[...tasks.matchAll(/^\s*[-*]\s+\[[xX]\]\s+([0-9.]+)/gm)].map(m=>m[1]);
  const accepted=new Set(s.completedBatches.flatMap(id=>s.batches?.[id]??[]));
  if(!ids.length||ids.length!==new Set(ids).size||ids.some(id=>!accepted.has(id))) refuse('unverified');
  if(check.action!=='delivery-checks'||check.root!==fs.realpathSync('.')||
     !s.digest||s.digest!==check.digest||s.envBlockedTasks?.length!==0||s.blocker||
     !['strict','regression','reviewA','reviewB'].every(k=>s.gates?.[k]===s.digest)||
     !/^\s*[-*]\s+\[[xX]\]/m.test(tasks)||/^\s*[-*]\s+\[ \]/m.test(tasks)) refuse('unverified');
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
  const safe=()=>git('-C',main,'branch','--show-current').trim()===s.mainBranch &&
    git('-C',main,'rev-parse','HEAD').trim()===s.baseSha &&
    !git('-C',main,'status','--porcelain','--untracked-files=all');
  if(!safe()) refuse('main-changed');
  const changed=[...lines(git('diff','HEAD','--name-only','--no-renames','-z')),
    ...lines(git('ls-files','--others','--exclude-standard','-z'))].filter(f=>f!==file);
  if(changed.some(f=>!files.includes(f)&&!s.localConfig?.includes(f))||
    files.some(f=>!changed.includes(f))) refuse('scope');
  const signature=f=>fs.existsSync(f)?hash(fs.readFileSync(f)):null;
  const signatures=files.map(signature);
  if(fingerprint('.',dir)!==s.digest) refuse('workspace-changed');
  git('--literal-pathspecs','add','--',...files);
  if(files.some((f,i)=>signature(f)!==signatures[i])) refuse('workspace-changed');
  const staged=lines(git('diff','--cached','--no-renames','--name-only','-z'));
  if(staged.length!==files.length||staged.some(f=>!files.includes(f))||git('diff','--name-only','-z'))
    refuse('staging-mismatch');
  const tree=git('write-tree').trim();
  s.deliveryCheckpoint={step:'prepared',tree};
  save(file,s);
  if(!safe()||git('rev-parse','HEAD').trim()!==s.baseSha) refuse('main-changed');
  git('commit','-m','OpenSpec: '+s.changeName);
  const commit=git('rev-parse','HEAD').trim();
  if(git('show','-s','--format=%P %T',commit).trim()!==s.baseSha+' '+tree||
     git('branch','--show-current').trim()!==s.worktreeBranch||git('diff','HEAD','--name-only'))
    refuse('commit-mismatch');
  s.deliveryCheckpoint={step:'committed',tree,commit};
  save(file,s);
  if(!safe()) refuse('main-changed');
  git('-C',main,'merge','--ff-only','--no-overwrite-ignore',commit);
  if(git('-C',main,'rev-parse','HEAD').trim()!==commit||
    git('-C',main,'branch','--show-current').trim()!==s.mainBranch) refuse('merge-mismatch');
  Object.assign(s,{phase:'COMPLETED',executionStatus:'FINISHED',mergedCommit:commit});
  s.deliveryCheckpoint.step='verified';
  save(file,s);
  return {delivery:'merged',commit};
}

function main(op,name,arg,...extra) {
  if(process.env.PIPELINE_RUNNING||!/^[a-zA-Z0-9][\w-]*$/.test(name??'')||extra.length) refuse('usage');
  const dir='openspec/changes/'+name+'/',file=dir+'workflow-state.json';
  const db=databasePath();
  if(fs.existsSync(db)||fs.realpathSync(file)!==path.resolve(file)) refuse('wrong-workspace');
  const s=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  if(s.changeName!==name||s.worktreeBranch!=='pipeline/'+name||git('branch','--show-current').trim()!==s.worktreeBranch)
    refuse('workspace-mismatch');
  if(['card','event'].includes(op)) {
    const list=fs.existsSync(dir+'tasks.md')?fs.readFileSync(dir+'tasks.md','utf8'):'';
    const boxes=[...list.matchAll(/^\s*[-*]\s+\[([ xX])\]\s+([\d.]+)/gm)];
    const done=new Set((s.completedBatches??[]).flatMap(id=>s.batches?.[id]??[]));
    const completed=boxes.filter(m=>m[1]!==' '&&done.has(m[2])).map(m=>m[2]);
    const stage=({INIT:'plan',ARTIFACTS_READY:'specReview',SPEC_PAUSED:'specReview',REVIEW_PASSED:'work',
      APPLYING:'work',APPLIED:'regression',REGRESSION_PASSED:'reviewA',CODE_REVIEW_PASSED:'deliver',COMPLETED:'complete'})[s.phase]??'work';
    const state=stage==='complete'||s.executionStatus==='FINISHED'?'done':
      s.phase==='SPEC_PAUSED'||s.phase==='ABORTED'||s.executionStatus!=='RUNNING'?'paused':'running';
    const now=Date.now();
    const data={change:name,stage,state,completed,total:boxes.length,started:s.startedAt,updated:s.updatedAt??now,
      reason:s.stopReason,commit:s.mergedCommit,delivery:s.mergedCommit?'merged':s.deliveryPolicy==='review'?'review':undefined,
      active:{task:s.inFlight?.tasks?.[0]}};
    const common=git('rev-parse','--path-format=absolute','--git-common-dir').trim();
    const log=path.join(common,'pipeline-'+name+'.jsonl');
    if(op==='event') {
      if(!/^(start|batch|stage|decision|test|pause|resume|finish)$/.test(arg??'')) refuse('event-type');
      const record={at:now,kind:arg,mode:s.mode,phase:s.phase,status:s.executionStatus,accepted:completed.length,
        total:boxes.length,checked:boxes.filter(m=>m[1]!==' ').length,base:s.baseSha,version:'3.2.0'};
      for(const k of ['elapsedMs','passed','failed','baseline','inputTokens','outputTokens','mavenMs','mavenRuns'])
        if(Number.isSafeInteger(s.metrics?.[k])&&s.metrics[k]>=0) record[k]=s.metrics[k];
      fs.appendFileSync(log,JSON.stringify(record)+'\n');
      return {log,...record};
    }
    if(arg&&!['brief','standard','detail'].includes(arg)) refuse('usage');
    const summary=card(data,[],now).split('| 输入 |')[0].trim();
    const counts='已勾选 '+boxes.filter(m=>m[1]!==' ').length+' / '+boxes.length+' · 已验批次 '+s.completedBatches.length;
    const metrics=s.metrics??{};
    const tests=['passed','failed','baseline'].every(k=>Number.isSafeInteger(metrics[k]))?
      '最近测试 · 通过 '+metrics.passed+' · 失败 '+metrics.failed+'（存量 '+metrics.baseline+'）':'';
    return {markdown:[arg==='brief'?summary.split('\n').slice(0,4).join('\n'):summary,counts,tests,
      arg==='detail'?'本地断点 · '+s.phase+' · '+(s.mode==='idle'?'闲时':'普通'):''].filter(Boolean).join('\n\n')};
  }
  if(op==='deliver'&&!arg) return withDeliveryLock(()=>deliver(s,dir,file));
  refuse('usage');
}
try { console.log(JSON.stringify(main(...process.argv.slice(2)))); }
catch(e) { console.log(JSON.stringify({error:e instanceof Refusal?e.message:'native-failed'}));process.exitCode=1; }
