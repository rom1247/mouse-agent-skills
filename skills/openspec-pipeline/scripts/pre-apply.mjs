import {createTree,regular,stat} from './runs.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { inspect, fingerprint } from './desktop.mjs';
import { git, hash, refuse, Refusal } from './workspace.mjs';
import { validator } from './pipeline.mjs';
import {draft,guidance} from './setup.mjs';
import {checklist} from './work.mjs';

const head = root => git('-C',root,'rev-parse','HEAD').trim();
const branch = root => git('-C',root,'branch','--show-current').trim();

// Independent of staging, untracked status and unrelated files in the primary tree.
function snapshot(root,dir) {
  const files = {};
  function visit(rel) {
    const full = path.resolve(root,rel);
    const stat = fs.lstatSync(full,{throwIfNoEntry:false});
    if (!stat) return;
    if (stat.isSymbolicLink() || fs.realpathSync(full)!==full) refuse('linked-artifact');
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(full).sort()) visit(rel+'/'+child);
    } else if (stat.isFile()) {
      const bytes = fs.readFileSync(full);
      if (rel===dir+'tasks.md' && /^\s*[-*+]\s+\[[xX]\]/m.test(bytes.toString())) refuse('already-applying');
      if (!bytes.toString().trim()) refuse('empty-artifact');
      files[rel]=hash(bytes);
    } else refuse('unsupported-artifact');
  }
  for (const name of ['explore.md','proposal.md','design.md','tasks.md','.openspec.yaml','specs']) visit(dir+name);
  for (const name of ['openspec/config.yaml','openspec/config.yml']) visit(name);
  const complete = ['explore.md','proposal.md','design.md','tasks.md'].every(name=>files[dir+name]) &&
    Object.keys(files).some(f=>f.startsWith(dir+'specs/') && /^specs\/[^/]+\/spec\.md$/.test(f.slice(dir.length)));
  const baseSha=head(root);
  return {baseSha,files,complete,digest:hash(JSON.stringify([baseSha,files]))};
}

function strict(change) {
  const [exe,...args]=validator(change);
  const run=spawnSync(exe,args,{encoding:'utf8',windowsHide:true});
  if (run.error) refuse('openspec-missing');
  if (run.status!==0) refuse('spec-invalid');
}

// Publish without overwriting a checkpoint created by another writer.
function publish(file,state) {
  const tmp=file+'.'+randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n',{flag:'wx'});
  try { fs.linkSync(tmp,file); }
  finally { fs.unlinkSync(tmp); }
}

function prepare(name,flag) {
  if(flag!==undefined&&!['--in-place','--keep-worktree'].includes(flag)) refuse('usage');
  const check=inspect(name,'normal');
  const primary=fs.realpathSync(git('worktree','list','--porcelain','-z').split('\0')[0].slice(9));
  const dir='openspec/changes/'+name+'/';
  const file=dir+'workflow-state.json';
  if(check.root!==primary) {
    if(flag||check.action!=='plan'||check.phase!=='INIT'||check.inFlight||
       !JSON.parse(fs.readFileSync(path.join(check.root,file),'utf8')).preparingSpecs) refuse('checkpoint-conflict');
    return check;
  }
  if(primary!==fs.realpathSync('.')||check.phase!==null||check.action!=='prepare-worktree') refuse('checkpoint-conflict');
  if(flag==='--in-place') return {...check,action:'prepare-in-place'};
  if(check.overlap.length||git('ls-files','--others','--ignored','--exclude-standard','--',dir).trim()||!check.mainBranch||git('ls-files','--',file).trim()) refuse('primary-conflict');
  const target=path.join(primary+'-wt',name);
  const parent=path.dirname(target);
  if(fs.existsSync(target)||fs.existsSync(parent)&&fs.realpathSync(parent)!==parent) refuse('target-conflict');
  const {runId}=createTree(check,name,flag==='--keep-worktree');
  const root=fs.realpathSync(target);
  let dest=root;
  for(const part of dir.split('/').filter(Boolean)){
    dest=path.join(dest,part);
    if(fs.lstatSync(dest,{throwIfNoEntry:false})?.isSymbolicLink()) refuse('linked-artifact');
    if(!fs.existsSync(dest)) fs.mkdirSync(dest);
  }
  publish(path.join(root,file),{runId,changeName:name,phase:'INIT',preparingSpecs:true,
    mainBranch:check.mainBranch,baseSha:check.mainHead,worktreeBranch:check.branch,worktreePath:root,
    completedBatches:[],envBlockedTasks:[],waivers:[],reviewRounds:{artifacts:0,code:0},
    deliveryPolicy:'ff-only',updatedAt:Date.now()});
  return inspect(name,'normal');
}

function main(op,name,arg,option,...extra) {
  if(op==='prepare'&&option===undefined) return prepare(name,arg);
  const binding=op==='bind';
  const pause=binding && (option==='--pause-after-spec' || extra[0]==='--pause-after-spec');
  if (option==='--pause-after-spec') option=undefined;
  else if (pause) extra.shift();
  if (!['snapshot','seal','bind'].includes(op) || extra.length ||
      (op==='snapshot' && arg!==undefined) ||
      (op==='seal' && (!/^[a-f0-9]{64}$/.test(arg) || !['0','1','2'].includes(option)))) refuse('usage');
  const check=inspect(name,binding ? arg : 'normal',binding ? option : undefined);
  const {root}=check;
  if (root!==fs.realpathSync('.')) refuse('wrong-workspace');
  const dir='openspec/changes/'+name+'/';
  const file=dir+'workflow-state.json';
  const isolated=!binding&&check.action==='plan'&&check.phase==='INIT';
  const rawInit=isolated?fs.readFileSync(file,'utf8'):null;
  if(isolated&&(!JSON.parse(rawInit).preparingSpecs||check.inFlight)) refuse('checkpoint-conflict');
  const primary=binding ? check.primary : root;
  if (binding ? check.action!=='bind-pre-apply' : !isolated&&(check.action!=='prepare-worktree' || check.phase!==null))
    refuse('checkpoint-conflict');
  if (!branch(primary) || git('-C',primary,'ls-files','--',file).trim()) refuse('invalid-primary');
  const current=snapshot(root,dir);
  if (!binding) {
    if (!current.complete) refuse('missing-artifacts');
    const prepared=draft(dir,()=>checklist(dir));
    if (op==='seal' && arg!==current.digest) refuse('review-outdated');
    strict(name);
    if (snapshot(root,dir).digest!==current.digest) refuse('review-outdated');
    if (op==='snapshot') return {digest:current.digest};
    if(isolated){
      const state=JSON.parse(rawInit);
      const dirty=git('status','--porcelain','--no-renames','-uall','-z').split('\0').filter(Boolean);
      if(dirty.some(line=>line.slice(3)!==file&&(!line.slice(3).startsWith(dir)||!Object.hasOwn(current.files,line.slice(3))))||
        state.baseSha!==current.baseSha||check.deliveryBlockers.some(b=>['BASE_CHANGED','BRANCH_CHANGED','MAIN_OVERLAP'].includes(b.code)))
        refuse('workspace-changed');
      delete state.preparingSpecs;
      Object.assign(state,prepared,{phase:'REVIEW_PASSED',digest:fingerprint(root,dir),updatedAt:Date.now(),
        specCheckpoint:{...current,strict:true},reviewRounds:{artifacts:Number(option),code:0}});
      const tmp=file+'.'+randomUUID();
      fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n',{flag:'wx'});
      try {
        if(fs.readFileSync(file,'utf8')!==rawInit||snapshot(root,dir).digest!==arg) refuse('review-outdated');
        fs.renameSync(tmp,file);
      } finally { if(fs.existsSync(tmp)) fs.unlinkSync(tmp); }
      return {phase:state.phase,digest:state.digest,root};
    }
    publish(file,{changeName:name,mainBranch:branch(root),baseSha:current.baseSha,
      phase:'REVIEW_PASSED',completedBatches:[],envBlockedTasks:[],waivers:[],
      reviewRounds:{artifacts:Number(option),code:0},updatedAt:Date.now(),
      preApply:{version:1,digest:current.digest,files:current.files}});
    return {phase:'REVIEW_PASSED',digest:current.digest};
  }
  const source=path.join(primary,file);
  const raw=fs.readFileSync(source,'utf8');
  const state=JSON.parse(raw);
  const proof=state.preApply;
  if (head(primary)!==current.baseSha || branch(primary)!==state.mainBranch ||
      branch(root)!==check.branch) refuse('base-mismatch');
  if (snapshot(primary,dir).digest!==current.digest) refuse('sync-required');
  const changed=Object.keys({...proof.files,...current.files}).filter(f=>proof.files[f]!==current.files[f]);
  const baseChanged=state.baseSha!==current.baseSha;
  // Committing the reviewed documents alone must not cost another model review.
  const docsOnly=baseChanged && /^[a-f0-9]{40,64}$/.test(state.baseSha) &&
    git('diff','--no-renames','--name-only','-z',state.baseSha,current.baseSha,'--')
      .split('\0').filter(Boolean).every(f=>f.startsWith(dir) && Object.hasOwn(current.files,f));
  const reviewedDigest=hash(JSON.stringify([state.baseSha,current.files]));
  const reuse=current.complete && (!baseChanged || docsOnly) && !changed.length && proof.digest===reviewedDigest;
  if (current.complete) strict(name);
  const digest=fingerprint(root,dir);
  if (snapshot(root,dir).digest!==current.digest || snapshot(primary,dir).digest!==current.digest ||
      fs.readFileSync(source,'utf8')!==raw) refuse('sync-required');
  const phase=reuse ? (pause ? 'SPEC_PAUSED' : 'REVIEW_PASSED') : current.complete ? 'ARTIFACTS_READY' : 'INIT';
  delete state.preApply;
  if(reuse) Object.assign(state,draft(dir,()=>checklist(dir)));
  Object.assign(state,{phase,pauseAfterSpec:pause,baseSha:current.baseSha,worktreePath:root,worktreeBranch:check.branch,
    mode:check.mode,requireDelivery:check.requireDelivery,deliveryPolicy:check.requireDelivery?'review':'ff-only',
    digest,updatedAt:Date.now(),preApplyReceipt:{...proof,reuse,changed,baseChanged}});
  const owner=path.join(git('rev-parse','--absolute-git-dir').trim(),'native-owner');
  if(stat(owner)) state.runId=regular(owner).toString();
  publish(file,state);
  // Only consume the untracked checkpoint we just transferred. Leave source documents intact.
  if (fs.readFileSync(source,'utf8')===raw) fs.unlinkSync(source);
  return {phase,reuse,changed,baseChanged,action:inspect(name,arg,option).action};
}

try {
  console.log(JSON.stringify(main(...process.argv.slice(2))));
} catch (e) {
  const error=e instanceof Refusal ? e.message : 'pre-apply-failed';
  const help=/setup|batches|behavior|test-map|invalid-red|criteria|schedule|unmapped/.test(error)?guidance('setup',error):{};
  console.log(JSON.stringify({error,...help}));
  process.exitCode=1;
}
