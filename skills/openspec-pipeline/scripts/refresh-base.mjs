import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {git,hash,refuse} from './workspace.mjs';
import {owned,checkState,location,home,identity,regular,read,real,stat,statePath,saveRun,directory} from './runs.mjs';
import {deliveryCheck} from './delivery-check.mjs';
import {fingerprint} from './desktop.mjs';

const split=s=>s.split('\0').filter(Boolean);
const at=(r,...args)=>git('-C',r.root,...args);
const diff=(a,b)=>split(git('diff','--name-only','--no-renames','-z',a,b,'--'));
const unsafe=f=>!f||/[:\\\r\n]/.test(f)||f.split('/').some(p=>!p||/^(\.{1,2}|\.git|workflow-state\.json|\.env.*|settings\.xml|maven\.config)$/i.test(p));

function snapshot(r,s,dir){
  if(at(r,'branch','--show-current').trim()!==r.branch||at(r,'rev-parse','HEAD').trim()!==r.base||
     at(r,'ls-files','-u')||['MERGE_HEAD','REBASE_HEAD','CHERRY_PICK_HEAD','index.lock','rebase-merge','rebase-apply','environment.lock']
       .some(n=>stat(path.join(r.dir,n)))) refuse('workspace-busy');
  const report=dir+'pipeline-report.md';
  const changed=[...split(at(r,'diff','HEAD','--name-only','--no-renames','-z')),
    ...split(at(r,'ls-files','--others','--exclude-standard','-z'))].filter(f=>f!==dir+'workflow-state.json'&&f!==report);
  const allowed=new Set(s.deliveryFiles??[...Object.values(s.behaviors??{}).flatMap(b=>b.files),
    ...(r.history?.at(-1)?.files??[])]);
  if(s.deliveryFiles?.some(f=>f!==report&&!changed.includes(f))) refuse('refresh-scope');
  if(!changed.length) refuse('empty-change');
  for(const f of changed){
    if(unsafe(f)||s.localConfig?.includes(f)||(!allowed.has(f)&&
       (s.deliveryFiles||!f.startsWith(dir)||!/^(proposal\.md|design\.md|explore\.md|tasks\.md|\.openspec\.yaml|specs\/[\w-]+\/spec\.md)$/.test(f.slice(dir.length)))))
      refuse('refresh-scope');
    let p=r.root;
    for(const part of f.split('/')){
      p=path.join(p,part);
      if(stat(p)?.isSymbolicLink()) refuse('linked-path');
    }
    if(stat(p)&&!stat(p).isFile()) refuse('refresh-scope');
  }
  // Never stage the user's index. Only freeze paths whose ownership was checked above.
  const index=path.join(home(r.runId),'snapshot-'+randomUUID());
  const run=(...args)=>execFileSync('git',args,{cwd:r.root,encoding:'utf8',stdio:'pipe',windowsHide:true,
    env:{...process.env,GIT_INDEX_FILE:index}}).trim();
  try{
    run('read-tree',r.base);
    run('--literal-pathspecs','add','-A','--',...changed);
    const tree=run('write-tree');
    if(JSON.stringify(diff(r.base,tree).sort())!==JSON.stringify(changed.sort())) refuse('refresh-scope');
    return {tree,changed};
  }finally{if(stat(index)?.isFile()) fs.unlinkSync(index);}
}

function merge(r,target,source){
  const upstream=diff(r.base,target);
  const overlap=source.changed.filter(f=>upstream.includes(f));
  if(overlap.length){
    for(const root of [r.root,r.main]){
      const attrs=split(git('-C',root,'check-attr','-z','merge','--',...overlap));
      if(attrs.some((v,i)=>i%3===2&&!['unspecified','set','text'].includes(v))) refuse('custom-merge');
    }
  }
  const tip=git('-c','user.name=OpenSpec','-c','user.email=pipeline@localhost','commit-tree',source.tree,
    '-p',r.base,'-m','Isolated snapshot '+r.runId).trim();
  let tree;
  try{tree=git('merge-tree','--write-tree','--name-only','-z',target,tip).split('\0')[0];}
  catch(e){
    if(e.status!==1) refuse('merge-tree-unavailable');
    const paths=e.stdout.split('\0').slice(1);
    return {conflicts:paths.slice(0,paths.indexOf(''))};
  }
  const files=diff(target,tree);
  if(files.length!==source.changed.length||files.some(f=>!source.changed.includes(f))) refuse('refresh-diff-changed');
  // Refuse a merge that loses a path from either side or redirects a rename.
  const delta=new Set(diff(source.tree,tree));
  if(upstream.some(f=>!delta.has(f))||[...delta].some(f=>!upstream.includes(f))) refuse('refresh-diff-changed');
  return {tree,files,upstream,overlap};
}

function createCandidate(r,pending,next){
  const {root,branch}=next;
  if(!pending.owner){
    if(stat(root)||git('branch','--list',branch).trim()) refuse('target-conflict');
    directory(path.dirname(root));
    git('worktree','add','-q','-b',branch,root,pending.target);
    const dir=real(at(next,'rev-parse','--absolute-git-dir').trim());
    if(real(root)!==root||path.dirname(dir)!==path.join(r.common,'worktrees')) refuse('ownership-mismatch');
    fs.writeFileSync(path.join(dir,'native-owner'),r.runId,{flag:'wx',mode:0o600});
    pending.owner={dir,gitId:identity(dir),treeId:identity(root)};
    saveRun(r,{refreshing:pending});
  }
  Object.assign(next,pending.owner);
  owned(next);
  if(at(next,'rev-parse','HEAD').trim()!==pending.target||at(next,'branch','--show-current').trim()!==branch||
     at(next,'diff','--name-only')||split(at(next,'ls-files','--others','--exclude-standard','-z')).some(f=>path.resolve(root,f)!==statePath(next)))
    refuse('candidate-changed');
  const before=at(next,'write-tree').trim();
  if(before!==pending.tree){
    if(before!==git('rev-parse',pending.target+'^{tree}').trim()||stat(statePath(next))) refuse('candidate-changed');
    at(next,'read-tree','-m','-u',pending.target,pending.tree);
  }
  if(at(next,'write-tree').trim()!==pending.tree||at(next,'diff','--name-only')) refuse('candidate-changed');
}

export function refreshBase(r){
  if(r.step!=='created'||r.pendingCommit) refuse('run-frozen');
  owned(r);
  const s=read(statePath(r));
  checkState(r,s);
  const live=deliveryCheck(r.main,s);
  if(!live.refresh?.eligible||s.generation!==r.generation||s.blocker||s.inFlight||s.deliveryCheckpoint)
    refuse(live.refresh?.reason??'refresh-not-allowed');
  const dir='openspec/changes/'+r.name+'/';
  // Resume the exact frozen attempt even if the target moved forward again.
  // Once activated, the next preflight sees the new advance and charges a separate attempt.
  const target=r.refreshing?.target??live.mainHead,generation=(r.generation??0)+1;
  if(target!==live.mainHead&&git('merge-base',target,live.mainHead).trim()!==target) refuse('history-diverged');
  if(git('ls-tree',target,'--',dir+'workflow-state.json',dir+'pipeline-report.md')) refuse('checkpoint-conflict');
  const source=snapshot(r,s,dir);
  const key=hash(JSON.stringify([s,source.tree,target]));
  let pending=r.refreshing;
  if(pending&&pending.key!==key) refuse('refresh-input-changed');
  if(!pending){
    const result=merge(r,target,source);
    if(result.conflicts) return {action:'blocked',reason:'merge-conflict',paths:result.conflicts,root:r.root};
    pending={key,target,...result,at:Date.now()};
    saveRun(r,{refreshing:pending});
  }
  const next={...r,...location(r,generation),generation,base:target};
  createCandidate(r,pending,next);
  const history=[...(r.history??[]),{root:r.root,branch:r.branch,base:r.base,target,source:source.tree,
    candidate:pending.tree,files:pending.files,overlap:pending.overlap,upstream:pending.upstream,at:pending.at}];
  const candidate={...s,generation,baseSha:target,worktreePath:next.root,worktreeBranch:next.branch,
    phase:'ARTIFACTS_READY',executionStatus:'PAUSED',deliveryStatus:'PENDING',deliveryBlockers:[],
    refresh:{generation,from:r.base,to:target,previousPhase:s.phase,review:'independent-A-B',overlap:pending.overlap,
      upstream:pending.upstream,files:pending.files},updatedAt:pending.at};
  for(const k of ['gates','coldReceipt','specCheckpoint','deliveryFiles','stopReason','acceptance','buildEnvironment',
    'buildRulings','metrics','workHistory','waivers','digest','observedAt']) delete candidate[k];
  candidate.waivers=[];
  const file=statePath(next);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  if(real(path.dirname(file))!==path.dirname(file)) refuse('linked-path');
  candidate.digest=fingerprint(next.root,dir);
  if(!stat(file)) fs.writeFileSync(file,JSON.stringify(candidate,null,2)+'\n',{flag:'wx'});
  if(JSON.stringify(read(file))!==JSON.stringify(candidate)) refuse('candidate-changed');
  const latest=deliveryCheck(r.main,s);
  if(hash(JSON.stringify([read(statePath(r)),snapshot(r,s,dir).tree,target]))!==key||
     latest.mainDirtyCount||latest.mainBranch!==r.mainBranch||fingerprint(next.root,dir)!==candidate.digest||
     latest.mainHead!==target&&git('merge-base',target,latest.mainHead).trim()!==target)
    refuse('refresh-input-changed');
  saveRun(r,{...next,history,refreshing:null});
  if(latest.mainHead!==target) return {action:generation<2?'refresh-base':'blocked',
    reason:generation<2?'target-advanced':'refresh-limit',runId:r.runId,root:r.root,branch:r.branch,generation};
  return {action:'review-spec',runId:r.runId,root:r.root,branch:r.branch,...candidate.refresh,digest:candidate.digest};
}
