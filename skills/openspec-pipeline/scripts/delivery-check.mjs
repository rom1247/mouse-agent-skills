import {git} from './workspace.mjs';

export function deliveryCheck(main,s,held=false,changed=[]) {
  const read=(...args)=>git('-C',main,...args).trimEnd();
  const mainBranch=read('branch','--show-current'), mainHead=read('rev-parse','HEAD');
  const dirty=read('status','--porcelain','--no-renames','--untracked-files=all','-z')
    .split('\0').filter(Boolean).map(x=>x.slice(3));
  const pending=s.deliveryCheckpoint;
  const committed=pending?.step==='committed';
  const merged=s.phase==='COMPLETED'&&Boolean(s.mergedCommit);
  const alreadyAdvanced=committed&&pending.commit===mainHead;
  const paths=new Set([...changed,...(s.deliveryFiles??[])]);
  const overlap=dirty.filter(f=>paths.has(f)||(!s.deliveryFiles&&f.startsWith('openspec/changes/'+s.changeName+'/')));
  const unrelated=dirty.filter(f=>!overlap.includes(f));
  const blockers=[];
  if(!mainBranch||s.mainBranch&&mainBranch!==s.mainBranch) blockers.push({code:'BRANCH_CHANGED',expected:s.mainBranch});
  if(s.baseSha&&mainHead!==s.baseSha&&!alreadyAdvanced&&!merged)
    blockers.push({code:'BASE_CHANGED',expected:s.baseSha});
  if(overlap.length) blockers.push({code:'MAIN_OVERLAP',paths:overlap,count:overlap.length});
  if(unrelated.length) blockers.push({code:'MAIN_UNRELATED',paths:unrelated,count:unrelated.length});
  const deliveryStatus=merged?'MERGED':held?'HELD':blockers.length?'BLOCKED':'PENDING';
  const runStatus=s.phase==='ABORTED'?'ABORTED':s.phase==='COMPLETED'||s.executionStatus==='FINISHED'?'COMPLETED':
    s.executionStatus==='BLOCKED'||s.blocker||s.phase==='CODE_REVIEW_PASSED'&&s.stopReason&&deliveryStatus==='BLOCKED'?'BLOCKED':s.phase==='SPEC_PAUSED'||s.executionStatus==='PAUSED'||s.specCheckpoint&&!s.executionStatus?'PAUSED':'RUNNING';
  const nextSteps=[];
  let refresh;
  if(s.runId&&!held&&!merged&&blockers.some(b=>b.code==='BASE_CHANGED')){
    let reason;
    if(blockers.length!==1) reason='main-not-ready';
    else if(s.fixedBase||s.requireDelivery||s.deliveryPolicy!=='ff-only'||s.delivery?.authorized===false) reason='policy';
    else if(pending||s.inFlight||s.preparingSpecs||['ABORTED','SPEC_PAUSED'].includes(s.phase)) reason='checkpoint';
    else if((s.generation??0)>=2) reason='refresh-limit';
    else {
      try{
        if(!/^[a-f0-9]{40,64}$/.test(s.baseSha)||read('merge-base',s.baseSha,mainHead)!==s.baseSha)
          reason='history-diverged';
      }catch(e){reason=e.status===1?'history-diverged':'history-unknown';}
    }
    refresh={eligible:!reason,reason,from:s.baseSha,to:mainHead,attempt:(s.generation??0)+1};
    if(!reason) nextSteps.push('在主区运行 finalize.mjs refresh-base '+s.runId+'，切换到返回的候选树后重新对账和验证。');
  }
  if(merged) nextSteps.push('已核验合回，保留终态记录。');
  else if(held) nextSteps.push('按既有策略保留，禁止自动合回。');
  else {
    if(!refresh?.eligible&&blockers.some(b=>b.expected)) nextSteps.push('目标分支或基线变化，停止直接交付，重新评估并验证。');
    if(dirty.length) nextSteps.push('保留原件，用户可在仓库外备份并核验后处理主区文件，再查 facts。主区提交会移动基线。');
    if(committed) nextSteps.push(alreadyAdvanced?'核对提交与树，仅恢复终态。':'核对提交与树，通过受锁交付恢复快进。');
    else if(pending?.step==='prepared') nextSteps.push('核对 HEAD、暂存树与门禁，禁止直接合并或重复提交。');
    else nextSteps.push('尚无交付提交，保留工作树，核对 git diff HEAD 和未跟踪文件。');
  }
  return {mainBranch,mainHead,refresh,mainDirtyCount:dirty.length,overlap,scopeKnown:Array.isArray(s.deliveryFiles),
    deliveryBlockers:blockers,deliveryStatus,runStatus,nextSteps,alreadyAdvanced};
}
