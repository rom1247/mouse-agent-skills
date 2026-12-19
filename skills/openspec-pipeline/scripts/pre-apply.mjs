import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { inspect, fingerprint } from './desktop.mjs';
import { git, hash, refuse, Refusal } from './workspace.mjs';
import { validator } from './pipeline.mjs';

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

function main(op,name,arg,option,...extra) {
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
  const primary=binding ? check.primary : root;
  if (binding ? check.action!=='bind-pre-apply' : check.action!=='prepare-worktree' || check.phase!==null)
    refuse('checkpoint-conflict');
  if (!branch(primary) || git('-C',primary,'ls-files','--',file).trim()) refuse('invalid-primary');
  const current=snapshot(root,dir);
  if (!binding) {
    if (!current.complete) refuse('missing-artifacts');
    if (op==='seal' && arg!==current.digest) refuse('review-outdated');
    strict(name);
    if (snapshot(root,dir).digest!==current.digest) refuse('review-outdated');
    if (op==='snapshot') return {digest:current.digest};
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
  Object.assign(state,{phase,pauseAfterSpec:pause,baseSha:current.baseSha,worktreePath:root,worktreeBranch:check.branch,
    mode:check.mode,requireDelivery:check.requireDelivery,deliveryPolicy:check.requireDelivery?'review':'ff-only',
    digest,updatedAt:Date.now(),preApplyReceipt:{...proof,reuse,changed,baseChanged}});
  publish(file,state);
  // Only consume the untracked checkpoint we just transferred. Leave source documents intact.
  if (fs.readFileSync(source,'utf8')===raw) fs.unlinkSync(source);
  return {phase,reuse,changed,baseChanged,action:inspect(name,arg,option).action};
}

try {
  console.log(JSON.stringify(main(...process.argv.slice(2))));
} catch (e) {
  console.log(JSON.stringify({error:e instanceof Refusal ? e.message : 'pre-apply-failed'}));
  process.exitCode=1;
}
