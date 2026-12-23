import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {git,hash,refuse} from './workspace.mjs';

export const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false});
export const real=f=>fs.realpathSync(f);
export function regular(f){
  if(!stat(f)?.isFile()||real(f)!==path.resolve(f)) refuse('unsafe-file');
  return fs.readFileSync(f);
}
export const read=f=>JSON.parse(regular(f).toString().replace(/^\uFEFF/,''));
export function atomic(file,value){
  const temp=file+'.'+randomUUID();
  fs.writeFileSync(temp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});
  fs.renameSync(temp,file);
}
export const common=()=>real(git('rev-parse','--path-format=absolute','--git-common-dir').trim());
export function directory(dir,create=false){
  if(create&&!stat(dir)) fs.mkdirSync(dir,{mode:0o700});
  if(!stat(dir)?.isDirectory()||real(dir)!==dir) refuse('unsafe-directory');
  return dir;
}
export function registry(create=false){
  const root=path.join(common(),'pipeline-runs');
  return create||stat(root)?directory(root,create):root;
}
export function home(id){
  if(!/^[a-f0-9-]{36}$/.test(id)) refuse('invalid-run');
  return directory(path.join(registry(),id));
}
export function location(r,generation=0){
  if(![0,1,2].includes(generation)) refuse('invalid-generation');
  const name=r.name+(generation?'.refresh-'+r.runId+'-'+generation:'');
  return {branch:'pipeline/'+name,root:path.join(r.main+'-wt',name)};
}
export function load(id){
  const r=read(path.join(home(id),'run.json'));
  const expected=location(r,r.generation);
  if(r.runId!==id||r.common!==common()||r.creator!=='native-4.4'||!/^[a-zA-Z0-9][\w-]*$/.test(r.name)||
    r.branch!==expected.branch||r.root!==expected.root) refuse('run-mismatch');
  return r;
}
export function saveRun(r,fields){
  Object.assign(r,fields,{updatedAt:Date.now()});
  atomic(path.join(home(r.runId),'run.json'),r);
}
export const statePath=r=>path.join(r.root,'openspec','changes',r.name,'workflow-state.json');
export function identity(dir){
  const s=fs.statSync(directory(dir),{bigint:true});
  return [s.dev,s.ino,s.birthtimeNs].join('-');
}
export function createTree(check,name,keep=false){
  const main=real('.');
  const root=path.join(main+'-wt',name);
  if(!/^[a-zA-Z0-9][\w-]*$/.test(name)||check.branch!=='pipeline/'+name||
     main!==real(git('worktree','list','--porcelain','-z').split('\0')[0].slice(9))||
     check.action!=='prepare-worktree'||!check.mainBranch||stat(root)) refuse('target-conflict');
  directory(path.dirname(root),true);
  const runId=randomUUID();
  directory(path.join(registry(true),runId),true);
  const r={runId,creator:'native-4.4',createdAt:Date.now(),main,root,name,common:common(),
    branch:check.branch,mainBranch:check.mainBranch,base:check.mainHead,keep};
  saveRun(r,{step:'creating'});
  git('worktree','add','-q','-b',r.branch,root,r.base);
  const dir=real(git('-C',root,'rev-parse','--absolute-git-dir').trim());
  if(real(root)!==root||path.dirname(dir)!==path.join(r.common,'worktrees')||
     git('-C',root,'rev-parse','HEAD').trim()!==r.base) refuse('run-mismatch');
  fs.writeFileSync(path.join(dir,'native-owner'),runId,{flag:'wx',mode:0o600});
  saveRun(r,{step:'created',dir,treeId:identity(root),gitId:identity(dir)});
  return r;
}
export function owned(r){
  if(identity(r.root)!==r.treeId||identity(r.dir)!==r.gitId||
    real(git('-C',r.root,'rev-parse','--absolute-git-dir').trim())!==r.dir||
    regular(path.join(r.dir,'native-owner')).toString()!==r.runId||
    stat(path.join(r.dir,'pipeline.sqlite'))) refuse('ownership-mismatch');
}
export function checkState(r,s){
  if(s.runId!==r.runId||s.changeName!==r.name||s.worktreePath!==r.root||s.worktreeBranch!==r.branch||
     s.baseSha!==r.base||s.mainBranch!==r.mainBranch||s.generation!==r.generation) refuse('run-mismatch');
}
// An OS-backed SQLite write lock expires even if the host kills the process.
export function exclusive(id,fn){
  const file=path.join(home(id),'guard.sqlite');
  if(stat(file)&&(!stat(file).isFile()||real(file)!==file)) refuse('unsafe-lock');
  const db=new DatabaseSync(file);
  try{
    try{db.exec('BEGIN IMMEDIATE');}catch{refuse('run-busy');}
    return fn(load(id));
  }finally{db.close();}
}
export function branchIdentity(r){
  const log=path.join(r.common,'logs','refs','heads',r.branch);
  return stat(log)?hash(regular(log)):null;
}
// Bind recovery to the exact commit accepted by native delivery before attempting the fast forward.
export function merging(s,commit){
  if(!s.runId) return;
  const r=load(s.runId);
  checkState(r,s);
  if(r.step!=='created'||r.pendingCommit&&r.pendingCommit!==commit) refuse('run-mismatch');
  saveRun(r,{pendingCommit:commit,branchIdentity:branchIdentity(r)});
}
export function merged(s,file){
  if(!s.runId) return;
  const r=load(s.runId);
  checkState(r,s);
  if(r.step!=='created'||s.deliveryCheckpoint?.step!=='verified'||s.phase!=='COMPLETED'||
     s.deliveryStatus!=='MERGED'||s.inFlight||s.deliveryPolicy==='review'||s.requireDelivery||
     s.delivery?.authorized===false||!s.mergedCommit||s.mergedCommit!==r.pendingCommit||s.mergedCommit!==s.deliveryCheckpoint.commit)
    refuse('unverified-delivery');
  saveRun(r,{commit:s.mergedCommit,deliveryStatus:'MERGED',step:'merged',
    stateHash:hash(regular(file)),cleanupStatus:r.keep||s.keepWorktree?'HELD':'PENDING'});
}
export function inventory(root){
  const files=new Map();
  function scan(dir){
    for(const item of fs.readdirSync(dir,{withFileTypes:true})){
      const f=path.join(dir,item.name);
      if(item.isDirectory()) scan(directory(f));
      else files.set(path.relative(root,f).split(path.sep).join('/'),hash(regular(f)));
    }
  }
  const target=path.join(root,'target');
  if(stat(target)) scan(directory(target));
  return files;
}
export function recordBuild(r,before){
  const file=path.join(r.dir,'build-files.json');
  const known=new Map(stat(file)?read(file):[]);
  const after=inventory(r.root);
  for(const [f,d] of after){
    if(before.has(f)&&before.get(f)!==known.get(f)) known.delete(f);
    else if(/^target\/(?:classes|test-classes|surefire-reports|maven-status|generated-(?:test-)?sources)\//.test(f))
      known.set(f,d);
  }
  atomic(file,[...known].filter(([f])=>after.has(f)));
}
