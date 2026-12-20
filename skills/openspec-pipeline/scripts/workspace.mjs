import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export class Refusal extends Error {}
export function refuse(reason) { throw new Refusal(reason); }
export const hash = input => createHash('sha256').update(input).digest('hex');

export function git(...args) {
  return execFileSync('git',['--no-optional-locks',...args],{
    encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','pipe'], maxBuffer:16*1024*1024
  });
}

export function databasePath() {
  const [top,dir,common] = git('rev-parse','--path-format=absolute','--show-toplevel',
    '--absolute-git-dir','--git-common-dir').trimEnd().split(/\r?\n/).map(p=>fs.realpathSync(p));
  if (top !== fs.realpathSync('.') || dir === common ||
      fs.realpathSync(path.resolve(dir,fs.readFileSync(path.join(dir,'gitdir'),'utf8').trim())) !==
      fs.realpathSync('.git')) refuse('linked-worktree-required');
  return path.join(dir,'pipeline.sqlite');
}

const strings = arr => Array.isArray(arr) && arr.length > 0 &&
  arr.every(s=>typeof s === 'string' && s.trim() && !s.includes('\0'));
export function validate(plan) {
  if (!/^[a-zA-Z0-9][\w-]*$/.test(plan.change ?? '') || !plan.branch ||
      !/^[0-9a-f]{40,64}$/.test(plan.baseSha) ||
      !['claude','zcode','codex'].includes(plan.executor?.kind) || !strings(plan.executor.command) ||
      (plan.executor.channel ?? 'normal') !== 'normal' ||
      !['json','stream-json'].includes(plan.executor.format ?? 'json') ||
      plan.executor.command.slice(1).some(arg => arg.startsWith('-')) ||
      !Number.isSafeInteger(plan.timeoutMs) || plan.timeoutMs <= 0 || plan.timeoutMs > 2147483647 ||
      !Array.isArray(plan.tasks) || !plan.tasks.length) refuse('invalid-plan');
  const seen = new Set();
  for (const {id,files,test,expect} of plan.tasks) {
    if (typeof id !== 'string' || !/^\d+(\.\d+)*$/.test(id) || seen.has(id) ||
        !strings(test) || !strings(expect) || !Array.isArray(files) ||
        files.some(f => typeof f !== 'string' || /[:\\\0]/.test(f) ||
          f.split('/').some(part => !part || /^\.{1,2}$|^\.git$/i.test(part)))) refuse('invalid-plan');
    seen.add(id);
  }
  if (plan.pipeline !== undefined) {
    const p = plan.pipeline;
    if (p && typeof p === 'object' && !Object.hasOwn(p,'delivery')) p.delivery='ff-only';
    if (!p || typeof p.mainBranch !== 'string' || !p.mainBranch ||
        plan.branch !== 'pipeline/'+plan.change || p.mainBranch === plan.branch ||
        !['review','ff-only'].includes(p.delivery) ||
        !strings(p.specFiles) || p.specFiles.some(f=>!/^specs\/[a-zA-Z0-9][\w-]*\/spec\.md$/.test(f)) ||
        !strings(p.regression?.test) || !strings(p.regression.expect) ||
        (p.regression.baselineFailed !== undefined && (!Array.isArray(p.regression.baselineFailed) ||
          p.regression.baselineFailed.some(x=>typeof x !== 'string' || p.regression.expect.includes(x)))) ||
        plan.tasks.some(t=>!t.files.length || t.files.some(f=>/^openspec\/changes\//i.test(f) ||
          /[\r\n*?\[\]]/.test(f) || f.split('/').some(s=>/[. ]$/.test(s))))) refuse('invalid-plan');
  }
}

function fingerprint(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) refuse('unsupported-file');
    return stat.mode + ':' + hash(fs.readFileSync(file));
  } catch (err) {
    if (err.code === 'ENOENT') return 'missing';
    throw err;
  }
}

// Porcelain v2 includes index object IDs even when a path was dirty before the attempt.
export function changedFiles(rows, root) {
  const files = new Map();
  for (const row of rows) {
    if (!row || row.startsWith('# ')) continue;
    const file = row.startsWith('? ') ? row.slice(2) : /^1 (?:\S+ ){7}(.+)$/s.exec(row)?.[1];
    if (!file) refuse('unsupported-diff');
    files.set(file,row+':'+fingerprint(path.join(root,file)));
  }
  return files;
}

export function snapshot(plan) {
  const rows = git('status','--porcelain=v2','--branch','--no-renames','--untracked-files=all','-z').split('\0');
  if (!rows.includes('# branch.oid '+plan.baseSha) ||
      !rows.includes('# branch.head '+plan.branch) || plan.branch === '(detached)') refuse('workspace-mismatch');
  const files = changedFiles(rows,'.');
  const list = 'openspec/changes/'+plan.change+'/tasks.md';
  if (plan.pipeline && !fs.existsSync(list))
    return {files,list,text:'',digest:hash(JSON.stringify([...files]))};
  if (fs.realpathSync(list) !== path.resolve(list)) refuse('invalid-checklist');
  const text = fs.readFileSync(list,'utf8');
  return {files,list,text,digest:hash(JSON.stringify([[list,hash(text)],...files]))};
}

function checkbox(id) {
  return new RegExp('^([ \\t]*[-*] +\\[)([ xX])(\\] +'+id.replaceAll('.','\\.')+'(?=\\s|$))','gm');
}

export function checked(text,id) {
  return id && /^[xX]$/.test(checkbox(id).exec(text)?.[2]);
}

export function validateChecklist(plan, before, previous) {
  for (const [i,task] of plan.tasks.entries()) {
    const matches = [...before.text.matchAll(checkbox(task.id))];
    const done = Math.max(previous?.completed.length ?? 0,previous?.recheckThrough ?? 0);
    const checked = matches[0]?.[2] !== ' ';
    if (matches.length !== 1 || (i < done && !checked) ||
        (checked && (!previous || i > done))) refuse('invalid-checklist');
  }
}

export function checkScope(before, after, task) {
  for (const file of new Set([...before.files.keys(),...after.files.keys()])) {
    if (before.files.get(file) !== after.files.get(file) &&
        file !== before.list && !task.files.includes(file)) return 'scope';
  }
  const pattern = checkbox(task.id);
  if (before.text.match(pattern)?.length !== 1 ||
      !['x','X'].some(mark => before.text.replace(pattern,'$1'+mark+'$3') === after.text)) return 'checklist';
}
