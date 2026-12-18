import path from 'node:path';
import fs from 'node:fs';
import { git, databasePath, refuse, snapshot } from './workspace.mjs';

export function locations(plan) {
  const dir = 'openspec/changes/'+plan.change+'/';
  return {dir, report:dir+'pipeline-report.md', explore:dir+'explore.md',
    artifacts:['proposal.md','design.md','tasks.md',...plan.pipeline.specFiles].map(f=>dir+f),
    code:[...new Set(plan.tasks.flatMap(t=>t.files))]};
}

function primary() {
  return fs.realpathSync(git('worktree','list','--porcelain','-z').split('\0')[0].slice(9));
}

export function prepare(plan) {
  if (!plan.pipeline || primary() !== fs.realpathSync('.') ||
      git('branch','--show-current').trim() !== plan.pipeline.mainBranch ||
      git('rev-parse','HEAD').trim() !== plan.baseSha) refuse('main-mismatch');
  const {dir,explore} = locations(plan);
  if (!fs.existsSync(explore) || git('status','--porcelain','--',dir)) refuse('commit-spec-first');
  git('ls-files','--error-unmatch','--',explore);
  const target = path.resolve('..',path.basename(process.cwd())+'-pipeline-'+plan.change);
  if (fs.existsSync(target)) refuse('worktree-exists');
  git('worktree','add','-b',plan.branch,target,plan.baseSha);
  return target;
}

export function checkPaths(plan, before) {
  const {artifacts,code,explore,report} = locations(plan);
  const allowed = new Set([...artifacts,...code]);
  if ([...before.files.keys()].some(f=>!allowed.has(f))) refuse('scope');
  for (const file of [...allowed,explore,report]) {
    let part = '.';
    for (const name of file.split('/')) {
      part = path.join(part,name);
      const stat = fs.lstatSync(part,{throwIfNoEntry:false});
      if (stat?.isSymbolicLink()) refuse('linked-path');
    }
  }
  if (!fs.statSync(explore,{throwIfNoEntry:false})?.isFile() ||
      !fs.readFileSync(explore,'utf8').trim()) refuse('missing-explore');
  if (fs.existsSync(report)) refuse('existing-report');
  if (git('diff','--cached','--name-only','-z')) refuse('staged-changes');
  if (primary() === fs.realpathSync('.')) refuse('linked-worktree-required');
}

export function reportPath() {
  return path.join(path.dirname(databasePath()),'pipeline-report.md');
}

function cell(value) {
  return String(value ?? '—').replace(/[\r\n|<>]/g,' ');
}

export function saveReport(state, history) {
  const rows = history.map(a=>[a.seq,a.task,a.reason,a.verified?.join(', '),a.baseline?.join(', '),
    a.evidence,a.findings?.join(' / '),
    a.tokens?.input,a.tokens?.output].map(cell).join(' | '));
  const lines = [
    '# OpenSpec · '+state.change, '',
    '分支 `'+state.branch+'` · 基线 `'+state.baseSha+'`',
    '', '状态 '+cell(state.state)+' · 阶段 '+cell(state.stage)+' · 验收 '+state.completed.length+'/'+state.total,
    '','交付 '+cell(state.delivery)+' · 提交 '+cell(state.commit)+' · 停止原因 '+cell(state.reason),
    '', '规格修复 '+state.specRounds+' 轮 · 代码修复 '+state.codeRounds+' 轮',
    '', '| 序号 | 任务或阶段 | 结果 | 已验证用例 | 存量失败 | 审查依据 | 发现 | 输入 | 输出 |',
    '|---|---|---|---|---|---|---|---|---|',...rows.map(row=>'| '+row+' |'),
    '', '复核变更和测试证据后再手工归档。若未快进合回，请先核对主分支与交付分支差异。',''
  ];
  const file = reportPath();
  fs.writeFileSync(file+'.tmp',lines.join('\n'));
  fs.renameSync(file+'.tmp',file);
  return file;
}

function safeMain(root, plan) {
  return git('-C',root,'branch','--show-current').trim() === plan.pipeline.mainBranch &&
    git('-C',root,'rev-parse','HEAD').trim() === plan.baseSha &&
    !git('-C',root,'status','--porcelain','--untracked-files=all');
}

// No reset, force, checkout, push, archive or cleanup. Preserve the SQLite audit trail.
export function withDeliveryLock(fn) {
  const lock=path.join(git('rev-parse','--path-format=absolute','--git-common-dir').trim(),'openspec-delivery.lock');
  const owner=JSON.stringify({pid:process.pid,root:process.cwd(),at:Date.now()});
  try { fs.writeFileSync(lock,owner,{flag:'wx'}); }
  catch(e) { if(e.code==='EEXIST') refuse('delivery-busy'); throw e; }
  try { return fn(); }
  finally { if(fs.readFileSync(lock,'utf8')===owner) fs.unlinkSync(lock); }
}

export function deliver(...args) {
  return withDeliveryLock(()=>deliverLocked(...args));
}
function deliverLocked(plan, state, before, history, checkpoint) {
  const {report,code} = locations(plan);
  const root = primary();
  if (!state.prepared) checkPaths(plan,before);
  if (!code.some(file=>before.files.has(file))) refuse('no-code-diff');
  if (snapshot(plan).digest !== state.workspace) refuse('workspace-changed');
  const file = saveReport({...state,state:'reviewed',delivery:'reviewed'},history);
  if (plan.pipeline.delivery === 'review') return {delivery:'review',report:file};
  if (!safeMain(root,plan)) refuse('main-changed');
  let prepared=state.prepared;
  if (!prepared) {
    const files = [...before.files.keys()];
    fs.copyFileSync(file,report,fs.constants.COPYFILE_EXCL);
    git('--literal-pathspecs','add','--',...files,report);
    const staged = git('diff','--cached','--no-renames','--name-only','-z').split('\0').filter(Boolean);
    if (staged.length !== files.length+1 || staged.some(f=>f!==report && !files.includes(f)) ||
        git('diff','--name-only','-z') || git('ls-files','--others','--exclude-standard','-z'))
      refuse('staging-mismatch');
    const current=snapshot(plan);
    for (const [name,signature] of before.files) {
      if (current.files.get(name)?.split(':').at(-1)!==signature.split(':').at(-1)) refuse('staging-mismatch');
    }
    prepared={tree:git('write-tree').trim(),digest:current.digest};
    if (checkpoint(prepared).request) refuse('requested');
  }
  const {tree,digest}=prepared;
  if (git('write-tree').trim()!==tree || snapshot(plan).digest!==digest) refuse('staging-mismatch');
  try { git('commit','-m','OpenSpec: '+plan.change); }
  catch { refuse('commit-failed'); }
  const commit = git('rev-parse','HEAD').trim();
  if (git('show','-s','--format=%P %T',commit).trim() !== plan.baseSha+' '+tree ||
      git('branch','--show-current').trim() !== plan.branch || git('status','--porcelain'))
    refuse('commit-mismatch');
  const outcome = {commit,delivery:'manual',report:file};
  if (!safeMain(root,plan)) return outcome;
  try {
    git('-C',root,'merge','--ff-only','--no-overwrite-ignore',commit);
    if (git('-C',root,'rev-parse','HEAD').trim() === commit) outcome.delivery='merged';
  } catch { /* A clean commit remains available for inspection. */ }
  return outcome;
}
