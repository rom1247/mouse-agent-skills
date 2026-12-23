import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {git,hash,refuse,Refusal} from './workspace.mjs';
import {withDeliveryLock} from './delivery.mjs';
import {inspect} from './desktop.mjs';
import {refreshBase} from './refresh-base.mjs';
import {archive,collect,verifyArchive} from './archive.mjs';
import {metrics,confirmedSessions} from './metrics.mjs';
import {read,regular,stat,real,branchIdentity,common,registry,home,load,saveRun,createTree,owned,checkState,exclusive,merged,statePath,directory} from './runs.mjs';

const split=s=>s.split('\0').filter(Boolean);
const reason=e=>e instanceof Refusal?e.message:'inspection-failed';
const trees=()=>git('worktree','list','--porcelain','-z').split('\0\0').filter(Boolean).map(block=>{
  const [loc,...fields]=split(block);
  return {root:path.resolve(loc.slice(9)),branch:fields.find(x=>x.startsWith('branch '))?.slice(18),
    locked:fields.some(x=>/^(locked|prunable)/.test(x))};
});
function native(r,op,...args){
  const script=fileURLToPath(new URL('./native.mjs',import.meta.url));
  const p=spawnSync(process.execPath,[script,op,r.name,...args],{cwd:r.root,windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024});
  const out=JSON.parse(p.stdout||'{}');
  if(p.status!==0||!p.stdout) refuse(out.error??'native-failed');
  return out;
}
function view(r){
  const card=[r.name,r.deliveryStatus==='MERGED'?'已合回 '+r.commit.slice(0,10):'未合回',
    ({CLEANED:'已清理',HELD:'保留工作树',BLOCKED:'清理受阻',PENDING:'待清理',RUNNING:'清理中'})[r.cleanupStatus],
    r.reason].filter(Boolean).join(' · ');
  return {card,...Object.fromEntries(['runId','name','root','branch','base','generation','history','refreshing','commit','deliveryStatus','cleanupStatus','step','reason','attempt','updatedAt','archiveDigest','keep']
    .map(k=>[k,r[k]])),next:r.cleanupStatus==='BLOCKED'?'resolve-and-resume':r.cleanupStatus==='PENDING'?'resume':undefined};
}
function legacy(t){
  const name=t.branch?.slice(9);
  const result={...t,name,cleanupStatus:'HELD',reason:'unregistered'};
  if(!t.branch?.startsWith('pipeline/')||!/^[\w-]+$/.test(name)) return result;
  try{
    directory(t.root);
    const dir=real(git('-C',t.root,'rev-parse','--absolute-git-dir').trim());
    if(stat(path.join(dir,'pipeline.sqlite'))) return {...result,reason:'sqlite'};
    const r={...t,name,dir,common:common()};
    if(!stat(statePath(r))) return {...result,reason:'no-checkpoint'};
    const s=read(statePath(r));
    if(s.changeName!==name||s.worktreeBranch!==t.branch) refuse('run-mismatch');
    const files=split(git('-C',t.root,'status','--porcelain','--ignored','-z'));
    return {...result,deliveryStatus:s.deliveryStatus,commit:s.mergedCommit,files,
      preview:collect(r,s).report};
  }catch(e){return {...result,previewError:reason(e)};}
}
function audit(){
  const runs=[],seen=new Set();
  if(stat(registry())) for(const id of fs.readdirSync(registry())){
    try{
      const r=load(id);
      const item=view(r);
      if(r.archiveDigest) item.archiveBytes=verifyArchive(r).bytes;
      if(stat(r.root)&&r.step!=='done'){
        try{owned(r);seen.add(r.root);}catch{item.warning='check-ownership';}
      }
      runs.push(item);
    }catch(e){runs.push({runId:id,warning:reason(e)});}
  }
  return {runs,retained:trees().slice(1).filter(t=>!seen.has(t.root)).map(legacy)};
}
function docker(...args){
  const p=spawnSync('docker',args,{windowsHide:true,encoding:'utf8',timeout:12000});
  if(p.status!==0) refuse('docker-unverified');
  return p.stdout.trim();
}
function mounts(r){
  if(process.env.DOCKER_HOST||!docker('context','inspect','--format','{{.Endpoints.docker.Host}}').match(/^(unix|npipe):/))
    refuse('docker-unverified');
  const ids=docker('ps','-aq','--no-trunc').split(/\s+/).filter(Boolean);
  const normalize=p=>p.replaceAll('\\','/').toLowerCase().replace(/^\/(?:run\/desktop\/mnt\/host\/|host_mnt\/|mnt\/)?([a-z])\//,'$1:/').replace(/\/+$/,'')+'/';
  for(let i=0;i<ids.length;i+=32){
    const out=docker('inspect','--format','{{json .Mounts}}',...ids.slice(i,i+32));
    for(const line of out.split(/\r?\n/)) for(const m of JSON.parse(line)??[]){
      if(m.Type!=='bind') continue;
      const source=normalize(m.Source);
      for(const f of [r.root,r.dir]){
        const target=normalize(f);
        if(source.startsWith(target)||target.startsWith(source)) refuse('container-mount');
      }
    }
  }
}
function files(r,detached=false,issues){
  const at=(...a)=>git('-C',r.root,...a);
  if(at('status','--porcelain','--ignore-submodules=none','--untracked-files=no')||
     at('ls-files','-v','-z').split('\0').some(x=>/^[a-zS] /.test(x))) refuse('tracked-changes');
  const tracked=new Set(split(at('ls-files','-z')));
  if(tracked.has('.gitmodules')) refuse('submodules-present');
  const manifest=path.join(r.dir,'build-files.json');
  const known=new Map(stat(manifest)?read(manifest):[]);
  const checkpoint=path.relative(r.root,statePath(r)).split(path.sep).join('/');
  if(tracked.has(checkpoint)) refuse('tracked-checkpoint');
  function visit(dir,rel=''){
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const f=path.join(dir,entry.name),key=rel+entry.name;
      if(entry.isSymbolicLink()||!entry.isDirectory()&&!entry.isFile()) refuse('linked-path');
      if(key==='.git') continue;
      if(entry.name==='.git') refuse('nested-repository');
      if(entry.isDirectory()){visit(directory(f),key+'/');continue;}
      if(tracked.has(key)) continue;
      if(key===checkpoint&&!detached&&hash(regular(f))===r.stateHash) continue;
      if(!key.startsWith('target/')||known.get(key)!==hash(regular(f))){
        if(!issues) refuse('unowned-file');
        issues.push({path:key,reason:known.has(key)?'hash-changed':'unregistered'});
      }
    }
  }
  visit(r.root);
}
function branchTip(r){
  return git('for-each-ref','--format=%(objectname)','refs/heads/'+r.branch).trim();
}
function mergedBase(r){
  if(!/^[a-f0-9]{40,64}$/.test(r.commit)||git('branch','--show-current').trim()!==r.mainBranch||
     git('merge-base',r.commit,'HEAD').trim()!==r.commit) refuse('main-history-changed');
}
function verifyTree(r,detached=false){
  owned(r);
  mergedBase(r);
  const list=trees().filter(t=>t.root===r.root||t.branch===r.branch);
  if(list.length!==1||list[0].root!==r.root||list[0].branch!==r.branch||list[0].locked||
     branchTip(r)!==r.commit||git('-C',r.root,'rev-parse','HEAD').trim()!==r.commit) refuse('tree-changed');
  for(const name of ['index.lock','MERGE_HEAD','REBASE_HEAD','CHERRY_PICK_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_START','environment.lock','environment.json'])
    if(stat(path.join(r.dir,name))) refuse('workspace-busy');
  // Git removes the private git-dir alongside the tree. Block on unrecognized local data.
  for(const entry of fs.readdirSync(r.dir,{withFileTypes:true})){
    if(entry.isSymbolicLink()) refuse('linked-path');
    if(entry.isDirectory()&&['logs','refs'].includes(entry.name)) continue;
    if(entry.isFile()&&(/^(?:HEAD|ORIG_HEAD|COMMIT_EDITMSG|commondir|gitdir|index|native-owner|environment\.guard|build-files\.json|pipeline-index\.json)$/.test(entry.name)||
       /^(?:maven-[\da-f-]{36}\.(?:json|log)|work-[\da-f-]{36}\.jsonl)$/.test(entry.name))) continue;
    refuse('unowned-git-file');
  }
  files(r,detached);
}
function event(r,kind){
  const f=path.join(r.common,'pipeline-'+r.name+'.jsonl');
  if(stat(f)&&regular(f).toString().split(/\r?\n/).filter(Boolean).some(line=>{
    const e=JSON.parse(line);
    return e.runId===r.runId&&e.kind===kind;
  })) return;
  const s=kind==='finish'?read(statePath(r)):{};
  const total=s.batches?Object.values(s.batches).flat().length:undefined;
  fs.appendFileSync(f,JSON.stringify({runId:r.runId,kind,base:r.base,at:Date.now(),version:'4.7.0',
    phase:'COMPLETED',status:'FINISHED',mode:s.mode,runStatus:'COMPLETED',deliveryStatus:'MERGED',
    accepted:total,checked:total,total,cleanupStatus:kind==='cleanup'?'CLEANED':r.cleanupStatus})+'\n');
}
function removeTree(r){
  const backup=path.join(home(r.runId),'pending-state.json');
  const file=statePath(r);
  const restore=()=>{
    owned(r);
    if(stat(backup)&&!stat(file)){
      directory(path.dirname(file));
      if(hash(regular(backup))!==r.stateHash) refuse('checkpoint-changed');
      fs.writeFileSync(file,regular(backup),{flag:'wx',mode:0o600});
    }
  };
  restore();
  if(!stat(file)||hash(regular(file))!==r.stateHash) refuse('checkpoint-changed');
  const s=read(file);
  checkState(r,s);
  event(r,'finish');
  if(stat(path.join(r.dir,'environment.json'))||stat(path.join(r.dir,'environment.lock')))
    refuse('environment-cleanup-required');
  const stats=native(r,'facts');
  const usage=native(r,'metrics');
  const proof=archive(r,collect(r,s,stats,usage));
  saveRun(r,{archiveDigest:proof.digest,step:'archived'});
  mounts(r);
  verifyTree(r);
  if(!stat(backup)) fs.writeFileSync(backup,regular(file),{flag:'wx',mode:0o600});
  if(hash(regular(backup))!==r.stateHash||hash(regular(file))!==r.stateHash) refuse('checkpoint-changed');
  saveRun(r,{step:'removingTree'});
  fs.unlinkSync(file);
  try{
    verifyTree(r,true);
    verifyArchive(r);
    if(stat(file)) refuse('checkpoint-changed');
    git('worktree','remove',r.root);
  }catch(e){
    if(stat(r.root)) restore();
    throw e;
  }
}
function finishCleanup(r){
  if(!['removingTree','branchPending','deletingBranch','removed'].includes(r.step)||stat(r.root)||stat(r.dir)||
    trees().some(t=>t.root===r.root||t.branch===r.branch)) refuse('tree-still-present');
  verifyArchive(r);
  mergedBase(r);
  const backup=path.join(home(r.runId),'pending-state.json');
  if(stat(backup)){
    if(hash(regular(backup))!==r.stateHash) refuse('checkpoint-changed');
    fs.unlinkSync(backup);
  }
  if(r.step==='removingTree') saveRun(r,{step:'branchPending'});
  if(branchTip(r)){
    if(r.step==='removed'||!r.branchIdentity||branchIdentity(r)!==r.branchIdentity||branchTip(r)!==r.commit||git('for-each-ref','--format=%(upstream)%(symref)','refs/heads/'+r.branch).trim())
      refuse('branch-changed');
    saveRun(r,{step:'deletingBranch'});
    git('branch','-d','--',r.branch);
  }
  if(branchTip(r)||stat(r.root)||stat(r.dir)) refuse('cleanup-incomplete');
  saveRun(r,{step:'removed'});
  event(r,'cleanup');
  saveRun(r,{step:'done',cleanupStatus:'CLEANED',reason:null});
}
function cleanup(r){
  if(r.cleanupStatus==='CLEANED'){verifyArchive(r);return view(r);}
  if(r.step==='created'){
    owned(r);
    const s=read(statePath(r));
    if(s.phase!=='COMPLETED') refuse('delivery-required');
    merged(s,statePath(r));
    r=load(r.runId);
  }
  if(r.deliveryStatus!=='MERGED') refuse('delivery-required');
  if(r.keep||r.cleanupStatus==='HELD'){
    owned(r);
    event(r,'finish');
    return view(r);
  }
  saveRun(r,{cleanupStatus:'RUNNING',attempt:(r.attempt??0)+1,reason:null});
  try{
    withDeliveryLock(()=>{
      if(['merged','archived'].includes(r.step)||r.step==='removingTree'&&stat(r.root)) removeTree(r);
      finishCleanup(r);
    });
  }catch(e){saveRun(r,{cleanupStatus:'BLOCKED',reason:reason(e)});}
  return view(r);
}
function plan(r){
  const result=view(r);
  try{
    if(r.archiveDigest) result.archiveBytes=verifyArchive(r).bytes;
    if(!r.commit||r.keep||['HELD','CLEANED'].includes(r.cleanupStatus)) return result;
    if(stat(r.root)){
      result.fileIssues=[];
      owned(r);
      files(r,false,result.fileIssues);
      verifyTree(r);
      mounts(r);
      result.preview=collect(r,read(statePath(r))).report;
    }else if(stat(r.dir)||!r.archiveDigest) refuse('tree-missing');
    mergedBase(r);
    if(branchTip(r)&&(!r.branchIdentity||branchIdentity(r)!==r.branchIdentity||branchTip(r)!==r.commit||
      git('for-each-ref','--format=%(upstream)%(symref)','refs/heads/'+r.branch).trim())) refuse('branch-changed');
    return {...result,wouldRemove:[...(stat(r.root)?[r.root]:[]),...(branchTip(r)?[r.branch]:[])]};
  }catch(e){return {...result,blocker:reason(e)};}
}
export function main(op,id,flag,...extra){
  if(process.env.PIPELINE_RUNNING||op!=='summary'&&(extra.length||flag!==undefined&&(flag!=='--keep-worktree'||!['create','deliver'].includes(op)))) refuse('usage');
  if(real('.')!==real(trees()[0].root)) refuse('primary-required');
  if(op==='audit'&&!id) return audit();
  if(op==='create') return view(createTree(inspect(id,'normal'),id,Boolean(flag)));
  let r=load(id);
  if(r.main!==real('.')) refuse('primary-required');
  if(op==='status') return view(r);
  if(op==='refresh-base') return exclusive(id,x=>withDeliveryLock(()=>refreshBase(x)));
  if(op==='plan') return plan(r);
  if(op==='report') return verifyArchive(r);
  if(op==='summary'){
    if(!r.archiveDigest&&stat(r.root)){
      owned(r);
      const s=read(statePath(r));
      checkState(r,s);
      const ids=flag?[flag,...extra]:s.hostSessionIds??[];
      const facts=native(r,'facts');
      const usage=metrics({...s,requireOverlap:true},ids);
      const {sessions,...host}=usage;
      return {...view(r),builds:facts.builds,blockers:facts.blockers,verifiedPhase:facts.verifiedPhase,host};
    }
    const {report}=verifyArchive(r);
    const ids=flag?[flag,...extra]:confirmedSessions(report.host?.confirmed);
    const usage=ids.length?metrics({mode:'idle',changeName:r.name,baseSha:r.base,runId:id,
      mergedCommit:r.commit,requireOverlap:true},ids):null;
    if(flag&&usage?.reason) refuse(usage.reason);
    const {sessions,phases,coding,...host}=usage??{};
    return {runId:id,commit:r.commit,deliveryStatus:r.deliveryStatus,cleanupStatus:r.cleanupStatus,
      counts:report.counts,mavenMs:report.mavenMs,failed:report.failed,fullRuns:report.fullRuns,regression:report.regression,
      host:usage?.totals?host:{...report.host,confirmed:undefined,totals:report.metrics,snapshot:true,refreshError:usage?.reason}};
  }
  if(!['deliver','resume'].includes(op)) refuse('usage');
  if(flag&&r.step!=='created'){
    return exclusive(id,x=>{
      if(!['merged','archived'].includes(x.step)) refuse('too-late-to-hold');
      owned(x);
      saveRun(x,{keep:true,cleanupStatus:'HELD',reason:null});
      return view(x);
    });
  }
  if(op==='deliver'&&r.step==='created'){
    const refreshed=exclusive(id,x=>{
      owned(x);
      checkState(x,read(statePath(x)));
      if(flag) saveRun(x,{keep:true});
      if(inspect(x.name,'normal').action==='refresh-base')
        return withDeliveryLock(()=>refreshBase(x));
    });
    if(refreshed) return refreshed;
    if(read(statePath(r)).phase!=='COMPLETED') native(r,'deliver');
  }
  return exclusive(id,cleanup);
}
if(import.meta.main) try{
  const result=main(...process.argv.slice(2));
  console.log(JSON.stringify(result));
  if(result.action==='blocked'||result.cleanupStatus==='BLOCKED'&&['resume','deliver'].includes(process.argv[2])) process.exitCode=2;
}catch(e){console.log(JSON.stringify({error:reason(e)}));process.exitCode=1;}
