// A dispatch can span several stable task groups. Notes never count as acceptance.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {inspect} from './desktop.mjs';
import {git,refuse} from './workspace.mjs';

export function checklist(dir) {
  const rows=fs.readFileSync(dir+'tasks.md','utf8').split(/\r?\n/);
  const tasks=new Map();
  for(const row of rows) {
    const box=row.match(/^\s*[-*+]\s+\[([ xX])\](.*)$/);
    if(!box) continue;
    const id=box[2].match(/^\s+(\d+(?:\.\d+)*)(?=\s|$)/)?.[1];
    if(!id||tasks.has(id)) refuse('invalid-checklist');
    tasks.set(id,box[1]!==' ');
  }
  if(!tasks.size) refuse('invalid-checklist');
  return tasks;
}

function notes(root,flight) {
  if(!flight?.dispatch) return [];
  if(!/^[a-f0-9-]{36}$/.test(flight.dispatch)) refuse('invalid-dispatch');
  const file=path.join(root,'work-'+flight.dispatch+'.jsonl');
  if(!fs.existsSync(file)) return [];
  if(!fs.lstatSync(file).isFile()) refuse('invalid-notes');
  return fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
}

export function work(op,args,s,dir,root,save) {
  const current=inspect(s.changeName,s.mode??'normal');
  if(current.root!==fs.realpathSync('.')||s.blocker) refuse('work-blocked');
  const tasks=checklist(dir);
  const all=Object.values(s.batches??{}).flat();
  if(all.length!==tasks.size||new Set(all).size!==all.length||all.some(id=>!tasks.has(id))||
     Object.values(s.batches).some(ids=>!Array.isArray(ids)||!ids.length)||
     s.completedBatches.some(b=>!Object.hasOwn(s.batches,b)||s.batches[b].some(id=>!tasks.get(id))))
    refuse('batch-map');
  const held=Object.assign(Object.create(null),s.deferredGroups);
  const blocked=new Set(s.envBlockedTasks??[]);
  const [arg,summary]=args;
  const active=op==='begin'?[]:s.inFlight?.groups??[];
  for(const [b,ids] of Object.entries(s.batches)) {
    if(active.includes(b)||s.completedBatches.includes(b)) continue;
    if(Object.hasOwn(held,b)&&JSON.stringify(held[b].tasks)!==JSON.stringify(ids)) refuse('batch-map');
    if(ids.some(id=>tasks.get(id)!==(held[b]?.checked?.includes(id)??false))) refuse('unexpected-check');
  }
  if(op==='begin') {
    if(args.length!==1||!['apply','resume-batches'].includes(current.action)) refuse('not-ready');
    const groups=arg.split(',');
    if(new Set(groups).size!==groups.length||groups.some(b=>!Object.hasOwn(s.batches,b)||
       s.completedBatches.includes(b)||s.batches[b].some(id=>blocked.has(id))))
      refuse('batch-unavailable');
    const dispatch=randomUUID();
    s.inFlight={dispatch,groups,tasks:groups.flatMap(b=>s.batches[b]),startedAt:Date.now(),operation:'code'};
    s.phase='APPLYING';
    s.executionStatus='RUNNING';
    save();
    return {...s.inFlight,resuming:groups.filter(b=>Object.hasOwn(held,b)).map(b=>held[b])};
  }
  const flight=s.inFlight;
  if(current.action!=='reconcile'||s.phase!=='APPLYING'||!flight?.dispatch||
     !Array.isArray(flight.groups)||!flight.groups.length||
     flight.groups.some(b=>!Object.hasOwn(s.batches,b)||s.completedBatches.includes(b))||
     JSON.stringify(flight.groups.flatMap(b=>s.batches[b]))!==JSON.stringify(flight.tasks))
    refuse('no-dispatch');
  const records=notes(root,flight);
  if(op==='note') {
    if(args.length!==2||!flight.groups.includes(arg)||!summary.trim()||summary.length>1200) refuse('invalid-note');
    const record={group:arg,summary,at:Date.now(),digest:current.digest};
    fs.appendFileSync(path.join(root,'work-'+flight.dispatch+'.jsonl'),JSON.stringify(record)+'\n');
    return {recorded:arg,accepted:false};
  }
  // Explicit parent acknowledgement after reviewing the actual diff and evidence.
  const defer=args.length===2&&summary==='defer';
  if((args.length!==1&&!defer)||arg!==current.digest) refuse('review-outdated');
  const hasBlock=flight.tasks.some(id=>blocked.has(id));
  if(hasBlock&&!defer) refuse('environment-blocked');
  if(defer&&!hasBlock) refuse('no-environment-block');
  const accepted=[],deferred=[];
  for(const b of flight.groups) {
    const ids=s.batches[b];
    const checked=ids.filter(id=>tasks.get(id));
    const entries=records.filter(r=>r.group===b);
    if(checked.length===ids.length&&entries.length&&!ids.some(id=>blocked.has(id))) {
      accepted.push(b);
      delete held[b];
    } else if(defer) {
      deferred.push(b);
      held[b]={
        group:b,tasks:ids,checked,notes:entries,dispatch:flight.dispatch
      };
    } else refuse('incomplete-work');
  }
  s.deferredGroups=held;
  (s.workHistory??=[]).push({...flight,notes:records,accepted,deferred,closedAt:Date.now(),digest:current.digest});
  s.completedBatches.push(...accepted);
  s.digest=current.digest;
  delete s.inFlight;
  save();
  return {accepted,deferred,remaining:tasks.size-s.completedBatches.flatMap(b=>s.batches[b]).length};
}

const paths=output=>output.split('\0').filter(Boolean);
export function scope(s,file) {
  const main=fs.realpathSync(git('worktree','list','--porcelain','-z').split('\0')[0].slice(9));
  const changed=[...paths(git('diff','HEAD','--name-only','--no-renames','-z')),
    ...paths(git('ls-files','--others','--exclude-standard','-z'))].filter(f=>f!==file);
  const files=s.deliveryFiles??[];
  const mainDirty=paths(git('-C',main,'status','--porcelain','--no-renames','--untracked-files=all','-z')).map(r=>r.slice(3));
  return {mainDirtyCount:mainDirty.length,mainBranch:git('-C',main,'branch','--show-current').trim(),
    mainHead:git('-C',main,'rev-parse','HEAD').trim(),overlap:changed.filter(f=>mainDirty.includes(f)),
    unlisted:changed.filter(f=>!files.includes(f)&&!s.localConfig?.includes(f)),
    missing:files.filter(f=>!changed.includes(f)),staged:paths(git('diff','--cached','--name-only','--no-renames','-z')).length,
    recordedStep:s.deliveryCheckpoint?.step??null};
}

// Read-only diagnostics, never a substitute for deliver's locked checks.
export function facts(s,file,root) {
  const seen=new Set();
  const builds={runs:0,elapsedMs:0,failed:0,repeated:0,unreadable:0};
  for(const name of fs.readdirSync(root).filter(f=>/^maven-[\da-f-]+\.json$/.test(f))) {
    const src=path.join(root,name);
    try {
      if(!fs.lstatSync(src).isFile()) throw Error();
      const r=JSON.parse(fs.readFileSync(src,'utf8'));
      if(!Number.isSafeInteger(r.elapsedMs)||r.elapsedMs<0||!Number.isInteger(r.exitCode)) throw Error();
      builds.runs++;
      builds.elapsedMs+=r.elapsedMs;
      if(r.exitCode) builds.failed++;
      if(r.source&&r.commandDigest&&r.fingerprint) {
        const key=JSON.stringify([r.source,r.commandDigest,r.fingerprint]);
        if(seen.has(key)) builds.repeated++;
        seen.add(key);
      }
    } catch { builds.unreadable++; }
  }
  const status=scope(s,file);
  return {...status,branchChanged:status.mainBranch!==s.mainBranch,baseChanged:status.mainHead!==s.baseSha,
    policy:s.deliveryPolicy,blocker:s.blocker??null,builds,closedDispatches:s.workHistory?.length??0,deferredGroups:s.deferredGroups??{},
    pendingNotes:notes(root,s.inFlight),lastDispatch:s.workHistory?.at(-1)??null};
}
