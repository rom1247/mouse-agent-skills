import {status} from './acceptance.mjs';
import {diagnostics} from './diagnostics.mjs';
import {load,owned,location,regular,stat} from './runs.mjs';
import {deliveryCheck} from './delivery-check.mjs';
// Read-only preflight for a native ZCode session. Never dispatch an agent or a CLI.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { changedFiles, hash, refuse, Refusal } from './workspace.mjs';

function git(cwd, ...args) {
  return execFileSync('git', ['--no-optional-locks', ...args], {
    cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'], maxBuffer:64*1024*1024
  }).trimEnd();
}

function readState(root, file, change) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) return null;
  if (fs.realpathSync(full) !== full) refuse('invalid-state-path');
  const state = JSON.parse(fs.readFileSync(full,'utf8').replace(/^\uFEFF/, ''));
  if (state?.changeName !== change || typeof state.phase !== 'string' || !Object.hasOwn(actions,state.phase) ||
      (state.mode !== undefined && !['normal','idle'].includes(state.mode)) ||
      (state.deliveryPolicy !== undefined && !['review','ff-only'].includes(state.deliveryPolicy)) ||
      (state.delivery?.authorized !== undefined && typeof state.delivery.authorized !== 'boolean') ||
      (state.requireDelivery !== undefined && typeof state.requireDelivery !== 'boolean') ||
      (state.inFlight != null && (typeof state.inFlight !== 'object' || Array.isArray(state.inFlight))) ||
      !Array.isArray(state.completedBatches)) refuse('invalid-state');
  return state;
}

// Index changes, tracked edits and new files all invalidate earlier evidence.
// State and reports are written after each checkpoint, so exclude those two paths.
export function fingerprint(root, dir) {
  const exclude = [dir+'workflow-state.json',dir+'pipeline-report.md'];
  const changes = git(root,'status','--porcelain=v2','--no-renames','--untracked-files=all','-z',
    '--','.',...exclude.map(f=>':(exclude)'+f));
  const files = changedFiles(changes.split('\0'),root);
  return hash(JSON.stringify([git(root,'rev-parse','HEAD'),...files]));
}

const actions = {
  INIT:'plan', ARTIFACTS_READY:'review-spec', SPEC_PAUSED:'await-confirmation',
  REVIEW_PASSED:'apply', APPLYING:'resume-batches', APPLIED:'regression',
  REGRESSION_PASSED:'review-code', CODE_REVIEW_PASSED:'delivery-checks',
  ABORTED:'resolve-blocker', COMPLETED:'done'
};

export function inspect(change, mode, flag, ...extra) {
  if (!/^[a-zA-Z0-9][\w-]*$/.test(change ?? '') || !['normal','idle'].includes(mode) ||
      (flag !== undefined && flag !== '--no-merge' && (flag !== '--deliver' || mode !== 'normal')) || extra.length)
    refuse('usage');
  if (process.env.PIPELINE_RUNNING) refuse('nested');
  const dir = 'openspec/changes/'+change+'/';
  const file = dir+'workflow-state.json';
  let branch = 'pipeline/'+change;
  const trees = git('.','worktree','list','--porcelain','-z').split('\0\0')
    .filter(Boolean).map(entry=>{
      const [location,...fields] = entry.split('\0');
      return {root:location.slice('worktree '.length),fields};
    });
  const primary = fs.realpathSync(trees[0].root);
  const retained=new Set();
  const original=trees.find(t=>t.fields.includes('branch refs/heads/'+branch));
  if(original&&original!==trees[0]){
    const marker=path.join(git(original.root,'rev-parse','--absolute-git-dir'),'native-owner');
    if(stat(marker)){
      const r=load(regular(marker).toString());
      if(r.name!==change||r.main!==primary) refuse('run-mismatch');
      if(r.generation){
        if(r.step==='done') return {root:primary,runId:r.runId,phase:'COMPLETED',action:'done',deliveryStatus:'MERGED'};
        owned(r);
        branch=r.branch;
        for(let g=0;g<r.generation;g++) retained.add(location(r,g).root);
      }
      if(r.refreshing) retained.add(location(r,(r.generation??0)+1).root);
    }
  }
  const linked = trees.filter(tree=>tree.fields.includes('branch refs/heads/'+branch));
  if (linked.length > 1 || linked[0] === trees[0]) refuse('ambiguous-worktree');
  if (trees.slice(1).some(tree=>tree !== linked[0] && !retained.has(path.resolve(tree.root)) && fs.existsSync(path.join(tree.root,file))))
    refuse('ambiguous-worktree');
  const root = linked.length ? fs.realpathSync(linked[0].root) : primary;
  const cwd = fs.realpathSync(git('.','rev-parse','--show-toplevel'));
  if (cwd !== root && cwd !== primary) refuse('unrelated-worktree');
  const gitDir = git(root,'rev-parse','--absolute-git-dir');
  if (fs.existsSync(path.join(gitDir,'pipeline.sqlite'))) refuse('local-runner-worktree');
  const state = readState(root,file,change);
  // The document checkpoint belongs to the primary tree until bind verifies both copies.
  const pending = root === primary ? state : !state && readState(primary,file,change);
  const policy = state || pending;
  const handoff = flag === '--no-merge' || (flag !== '--deliver' &&
    (policy?.requireDelivery === true || policy?.delivery?.authorized === false || policy?.deliveryPolicy === 'review'));
  const delivery=deliveryCheck(primary,policy??{changeName:change},handoff);
  if (pending && Object.hasOwn(pending,'preApply')) {
    if (pending.preApply?.version !== 1 || pending.phase !== 'REVIEW_PASSED' ||
        pending.completedBatches.length || pending.inFlight || pending.worktreePath ||
        !/^[a-f0-9]{64}$/.test(pending.preApply.digest) || !pending.preApply.files ||
        typeof pending.preApply.files!=='object' || Array.isArray(pending.preApply.files) ||
        ![0,1,2].includes(pending.reviewRounds?.artifacts)) refuse('invalid-pre-apply');
    if (root === primary && git(root,'branch','--list',branch)) refuse('missing-worktree');
    return {...delivery,mode,root,primary,branch,phase:pending.phase,preApply:true,
      action:root === primary ? 'prepare-worktree' : 'bind-pre-apply',
      requireDelivery:handoff,
      completedBatches:[],inFlight:null};
  }
  if (state && Object.hasOwn(state,'preApply')) refuse('unbound-pre-apply');
  const result = {...delivery,mode,root,branch,review:mode === 'idle' ? 'serial-foreground' : 'parallel-if-available',
    runId:state?.runId,phase:state?.phase ?? null,requireDelivery:handoff,completedBatches:state?.completedBatches ?? [],
    inFlight:state?.inFlight ?? null};
  if (root === primary) {
    if (state?.phase === 'COMPLETED') return {...result,action:'done'};
    if (state?.worktreePath || (state && !['INIT','ARTIFACTS_READY','SPEC_PAUSED','REVIEW_PASSED','ABORTED'].includes(state.phase)) ||
        git(root,'branch','--list',branch)) refuse('missing-worktree');
    if (state && ['SPEC_PAUSED','ABORTED'].includes(state.phase))
      return {...result,action:actions[state.phase]};
    return {...result,action:'prepare-worktree'};
  }
  if (!state || state.worktreeBranch !== branch || !path.isAbsolute(state.worktreePath || '') ||
      fs.realpathSync(state.worktreePath) !== root ||
      git(root,'branch','--show-current') !== branch) refuse('workspace-mismatch');
  if (state.phase === 'COMPLETED') return {...result,action:'done'};
  const head=git(root,'rev-parse','HEAD');
  const cp=state.deliveryCheckpoint;
  if(state.runId&&!cp) Object.assign(result,diagnostics(root,state,delivery,fingerprint(root,dir)));
  if(delivery.refresh?.eligible&&head===state.baseSha)
    return {...result,action:'refresh-base',digest:fingerprint(root,dir)};
  if(fs.existsSync(path.join(root,dir,'tasks.md'))){
    result.acceptance=status(root,dir,gitDir,state);
    if(['APPLIED','REGRESSION_PASSED','CODE_REVIEW_PASSED'].includes(state.phase)&&!result.acceptance.ready)
      return {...result,action:'verify-acceptance',digest:fingerprint(root,dir)};
  }
  if(state.phase==='CODE_REVIEW_PASSED'&&['prepared','committed'].includes(cp?.step)){
    if(head!==(cp.step==='prepared'?state.baseSha:cp.commit)) refuse('head-changed');
    return {...result,action:handoff?'handoff':'recover-delivery',recordedStep:cp.step};
  }
  if (head !== state.baseSha) refuse('head-changed');
  const digest = fingerprint(root,dir);
  let action = actions[state.phase];
  if(result.blockers?.some(b=>b.code==='shared-service')) action='prepare-local-environment';
  else if(result.blockers?.some(b=>['regression-unverified','missing-gates'].includes(b.code))) action='revalidate';
  if (handoff && action === 'delivery-checks') action = 'handoff';
  if (!['await-confirmation','resolve-blocker'].includes(action)) {
    if (state.inFlight) action = 'reconcile';
    else if (state.digest !== digest && (state.phase !== 'INIT' || state.digest != null))
      action = 'revalidate';
  }
  return {...result,action,digest};
}

if (import.meta.main) try {
  console.log(JSON.stringify(inspect(...process.argv.slice(2))));
} catch (err) {
  console.log(JSON.stringify({error:err instanceof Refusal ? err.message : 'inspect-failed'}));
  process.exitCode = 1;
}
