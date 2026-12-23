import {commands} from './setup.mjs';
import {status,requireEvidence} from './acceptance.mjs';
import {dispatchPlan} from './schedule.mjs';
import {indexProject} from './context.mjs';
import {deliveryCheck} from './delivery-check.mjs';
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
  if(!flight?.dispatch||flight.operation==='repair') return [];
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
    if(current.blockers?.some(b=>b.code==='shared-service')) refuse('shared-service');
    if(current.refresh&&!current.requireDelivery) refuse(current.refresh.eligible?'refresh-base-required':'base-blocked');
    if(args.length>2||!arg||!['apply','resume-batches'].includes(current.action)) refuse('not-ready');
    const groups=arg.split(',');
    if(new Set(groups).size!==groups.length||groups.some(b=>!Object.hasOwn(s.batches,b)||
       s.completedBatches.includes(b)||s.batches[b].some(id=>blocked.has(id))))
      refuse('batch-unavailable');
    if(status('.',dir,root,s).reason) refuse('review-criteria');
    const route=dispatchPlan(s,groups,summary);
    let context;
    try{context=indexProject(route.query);}catch{context={warning:'search-source',misses:route.query};}
    const dispatch=randomUUID();
    s.inFlight={dispatch,groups,route,index:{reused:context.reused,sharedHits:context.sharedHits,
      returned:context.matches?.length,files:context.matches?.map(m=>m.file),misses:context.misses},tasks:groups.flatMap(b=>s.batches[b]),startedAt:Date.now(),operation:'code'};
    s.phase='APPLYING';
    s.executionStatus='RUNNING';
    save();
    const fixtures=[...new Set(Object.values(s.behaviors??{}).filter(b=>b.tasks.some(t=>s.inFlight.tasks.includes(t))).map(b=>b.fixture))];
    return {...s.inFlight,context,fixtures,verification:commands(s,s.inFlight.tasks),resuming:groups.filter(b=>Object.hasOwn(held,b)).map(b=>held[b])};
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
  const pause=args.length===2&&['capacity','diagnosis','retry'].includes(summary);
  const defer=args.length===2&&summary==='defer';
  if((args.length!==1&&!defer&&!pause)||arg!==current.digest) refuse('review-outdated');
  const hasBlock=flight.tasks.some(id=>blocked.has(id));
  if(hasBlock&&!defer) refuse('environment-blocked');
  if(defer&&!hasBlock) refuse('no-environment-block');
  const accepted=[],deferred=[];
  for(const b of flight.groups) {
    const ids=s.batches[b];
    const checked=ids.filter(id=>tasks.get(id));
    const entries=records.filter(r=>r.group===b);
    if(checked.length===ids.length&&entries.length&&!ids.some(id=>blocked.has(id))) {
      if(flight.remaining) refuse('incomplete-work');
      accepted.push(b);
      delete held[b];
    } else if(pause&&!checked.length&&!entries.length) {
      if(!accepted.length) refuse('incomplete-work');
      (flight.remaining??=[]).push(b);
    } else if(defer) {
      deferred.push(b);
      held[b]={
        group:b,tasks:ids,checked,notes:entries,dispatch:flight.dispatch
      };
    } else refuse('incomplete-work');
  }
  if(pause){
    if(!flight.remaining?.length) refuse('no-remaining-work');
    flight.stopReason=summary;
    s.routing[flight.remaining[0]].split=summary;
  }
  requireEvidence(s,dir,root,accepted);
  s.deferredGroups=held;
  (s.workHistory??=[]).push({...flight,notes:records,accepted,deferred,closedAt:Date.now(),digest:current.digest});
  s.completedBatches.push(...accepted);
  s.digest=current.digest;
  delete s.inFlight;
  save();
  try{indexProject();}catch{} // Non-authoritative cache. begin retries on the next dispatch.
  return {accepted,deferred,remaining:tasks.size-s.completedBatches.flatMap(b=>s.batches[b]).length};
}

const paths=output=>output.split('\0').filter(Boolean);
export function scope(s,file) {
  const main=fs.realpathSync(git('worktree','list','--porcelain','-z').split('\0')[0].slice(9));
  const compare=s.deliveryCheckpoint?.commit&&s.baseSha?s.baseSha:'HEAD';
  const changed=[...paths(git('diff',compare,'--name-only','--no-renames','-z')),
    ...paths(git('ls-files','--others','--exclude-standard','-z'))].filter(f=>f!==file);
  const files=s.deliveryFiles??[];
  return {...deliveryCheck(main,s,s.requireDelivery||s.deliveryPolicy==='review'||s.delivery?.authorized===false,changed),
    unlisted:changed.filter(f=>!files.includes(f)&&!s.localConfig?.includes(f)),
    missing:files.filter(f=>!changed.includes(f)),staged:paths(git('diff','--cached','--name-only','--no-renames','-z')).length,
    recordedStep:s.deliveryCheckpoint?.step??null};
}

// Older builds have counts but no predeclared intent.
function legacyOutcome(r) {
  if(!r.exitCode) return 'pass';
  if(r.reason==='compile') return 'compile-error';
  if(r.reason==='timeout') return 'timeout';
  if(r.reason==='dependency') return 'environment';
  if(r.lastSummary?.[2]>0) return 'test-error';
  if(r.lastSummary?.[1]>0) return 'assertion-failure';
  return 'unknown';
}

// Read-only diagnostics, never a substitute for deliver's locked checks.
export function facts(s,file,root) {
  const seen=new Set();
  const current=new Set([...(s.workHistory??[]),s.inFlight].filter(Boolean).map(x=>x.dispatch));
  const passedAt=new Map();
  const passedRows=new Map(),failedRows=new Map();
  const timings={taskRuns:0,coldRuns:0,starts:0,prepareMs:0,allocateMs:0,releaseMs:0,unreleased:0,
    springStarts:0,springMs:0,mysqlStarts:0,mysqlMs:0,flywayMs:0,wallMs:0,firstValidation:[],failures:[]};
  const timeline=[];
  const retries=new Map();
  const flights=[...(s.workHistory??[]),s.inFlight].filter(Boolean);
  const builds={history:0,passedReceipts:[],intents:Object.create(null),dispatches:Object.create(null),classifications:Object.create(null),outcomes:Object.create(null),exceptions:[],runs:0,elapsedMs:0,failed:0,repeated:0,unreadable:0};
  for(const name of fs.readdirSync(root).filter(f=>/^maven-[\da-f-]+\.json$/.test(f))) {
    const src=path.join(root,name);
    try {
      if(!fs.lstatSync(src).isFile()) throw Error();
      const r=JSON.parse(fs.readFileSync(src,'utf8'));
      if(!Number.isSafeInteger(r.elapsedMs)||r.elapsedMs<0||!Number.isInteger(r.exitCode)) throw Error();
      if(r.change&&r.change!==s.changeName||r.base&&r.base!==s.baseSha||
        r.dispatch&&!current.has(r.dispatch)||!r.dispatch&&s.startedAt&&r.at<s.startedAt){builds.history++;continue;}
      timeline.push({name,at:r.at,buildAt:r.environment?.buildStartedAt??(r.environment?.mode==="cold"?r.startedAt:null),startedAt:r.startedAt??r.at-r.elapsedMs,dispatch:r.dispatch,label:r.classification,
        diagnosed:r.diagnosedAt,failed:r.exitCode!==0,method:r.diagnostic?.failures?.[0]?.method});
      timings.wallMs+=r.wallMs??r.elapsedMs;
      for(const k of ['springStarts','springMs','mysqlStarts','mysqlMs','flywayMs']) timings[k]+=r.startup?.[k]??0;
      if(r.environment?.mode==='task'){
        timings.taskRuns++;
        if(r.environment.started) timings.starts++;
        if(!r.environment.released) timings.unreleased++;
        for(const k of ['prepareMs','allocateMs','releaseMs']) timings[k]+=r.environment[k]??0;
      }else if(r.environment?.mode==='cold'){
        timings.coldRuns++;
        if(r.full) timings.coldFullRuns=(timings.coldFullRuns??0)+1;
      }
      const intent=r.intent??'unknown';
      builds.intents[intent]=(builds.intents[intent]??0)+1;
      if(r.exitCode===0&&!r.verification?.issues?.length&&r.unchanged&&r.lastSummary?.[0]>0&&r.lastSummary.length===4&&r.lastSummary.slice(1).every(n=>n===0)&&r.xml?.length){
        builds.passedReceipts.push(name);
        passedAt.set(name,r.at);
        passedRows.set(name,r.rows??{});
      }
      const outcome=r.diagnostic?.outcome??legacyOutcome(r);
      const label=r.classification??(r.exitCode?'unknown':'pass');
      if(r.exitCode&&r.rows) failedRows.set(name,Object.entries(r.rows).filter(([,row])=>row.failures||row.errors));
      builds.outcomes[outcome]=(builds.outcomes[outcome]??0)+1;
      builds.classifications[label]=(builds.classifications[label]??0)+1;
      if(label==='unverified'||label==='unexpected-pass'||r.exitCode&&label!=='expected-red'||r.unchanged===false||r.intent==='red'&&!r.exitCode)
        builds.exceptions.push({name,outcome,label,intent,at:r.at,method:r.diagnostic?.failures?.[0]?.method,
          ruling:s.buildRulings?.[name]});
      if(r.dispatch){
        const batch=builds.dispatches[r.dispatch]??={groups:r.groups,runs:0,expectedRed:0,passed:0,attention:0};
        batch.runs++;
        if(label==='unverified'||!r.unchanged||!r.source||!r.fingerprint) batch.attention++;
        else if(label==='expected-red') batch.expectedRed++;
        else if(!r.exitCode&&r.lastSummary?.[0]>0&&r.lastSummary.slice(1).every(n=>!n)&&r.xml?.length) batch.passed++;
        else batch.attention++;
      }
      builds.runs++;
      builds.elapsedMs+=r.elapsedMs;
      if(r.exitCode) builds.failed++;
      if(r.source&&r.commandDigest&&r.fingerprint) {
        const key=JSON.stringify([r.source,r.commandDigest,r.fingerprint]);
        if(seen.has(key)) builds.repeated++;
        seen.add(key);
        const group=key+':'+r.exitCode+':'+outcome;
        if(!retries.has(group)) retries.set(group,{outcome,exitCode:r.exitCode,receipts:[],
          next:r.exitCode?'maven-detail':'check-coverage-and-environment'});
        retries.get(group).receipts.push(name);
      }
    } catch { builds.unreadable++; }
  }
  timeline.sort((a,b)=>a.startedAt-b.startedAt);
  for(const f of flights){
    const records=timeline.filter(r=>r.dispatch===f.dispatch&&r.startedAt>=f.startedAt);
    const red=records.find(r=>r.label==='expected-red');
    timings.firstValidation.push({groups:f.groups,firstCommandMs:records.length?records[0].startedAt-f.startedAt:null,
      firstBuildMs:records[0]?.buildAt?records[0].buildAt-f.startedAt:null,
      firstRedMs:red?red.at-f.startedAt:null});
  }
  for(const r of timeline.filter(r=>r.failed&&r.label!=='expected-red')){
    const retest=s.buildRulings?.[r.name]?.retest;
    timings.failures.push({receipt:r.name,method:r.method,diagnosticMs:r.diagnosed?r.diagnosed-r.at:null,
      toRetestMs:passedAt.get(retest)>r.at?passedAt.get(retest)-r.at:null});
  }
  builds.timings=timings;
  const live=scope(s,file);
  builds.exceptionCount=builds.exceptions.length;
  for(const x of builds.exceptions){
    const retest=x.ruling?.retest;
    const rows=passedRows.get(retest);
    const matches=([method,row])=>rows?.[method]?.total===row.total&&
      !rows[method].errors&&!rows[method].skipped&&!rows[method].failures;
    x.resolved=Boolean(x.ruling?.reason&&passedAt.get(retest)>x.at&&(failedRows.get(x.name)??[]).every(matches));
  }
  builds.unresolved=builds.exceptions.filter(x=>!x.resolved).length;
  builds.repeatedCommands=[...retries.values()].filter(g=>g.receipts.length>1);
  timings.coldFullRuns??=0;
  const acceptance=status('.',path.dirname(file)+'/',root,s);
  return {...live,branchChanged:live.mainBranch!==s.mainBranch,baseChanged:live.mainHead!==s.baseSha,
    acceptance,policy:s.deliveryPolicy,blocker:s.blocker??null,builds,closedDispatches:s.workHistory?.length??0,deferredGroups:s.deferredGroups??{},
    pendingNotes:notes(root,s.inFlight),lastDispatch:s.workHistory?.at(-1)??null};
}
