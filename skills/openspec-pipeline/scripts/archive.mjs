import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {hash,refuse} from './workspace.mjs';
import {home,regular,read,stat,directory,statePath,atomic} from './runs.mjs';
const jsonLines=raw=>raw.toString().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
const pick=(o,fields)=>Object.fromEntries(fields.split(' ').filter(k=>o?.[k]!==undefined).map(k=>[k,o[k]]));
const numeric=o=>Object.fromEntries(Object.entries(o??{}).filter(([,v])=>Number.isFinite(v)));
const sha=x=>/^[a-f0-9]{40,64}$/.test(x)?x:null;
const code=x=>typeof x==='string'&&/^[\w.-]{1,90}$/.test(x)?x:undefined;
const eventFields='at kind mode phase status accepted total checked base version runStatus deliveryStatus elapsedMs passed failed baseline inputTokens outputTokens mavenMs mavenRuns';
function projectBuild(b){
  if(!Number.isInteger(b.exitCode)||!Number.isFinite(b.elapsedMs)) refuse('invalid-receipt');
  return {...numeric(pick(b,'exitCode elapsedMs wallMs at startedAt diagnosedAt')),source:sha(b.source),
    commandDigest:sha(b.commandDigest),dispatch:code(b.dispatch),intent:code(b.intent),classification:code(b.classification),
    summary:b.lastSummary?.map(Number),outcome:code(b.diagnostic?.outcome),startup:numeric(b.startup),
    environment:{...numeric(b.environment),mode:code(b.environment?.mode),released:b.environment?.released===true,
      started:b.environment?.started===true,migrations:sha(b.environment?.migrations)},full:b.full===true,
    reports:b.xml?.map(x=>sha(x.hash)),issues:b.verification?.issues?.length,
    rows:Object.entries(b.rows??{}).map(([method,row])=>({method:hash(method),...numeric(row),
      failedRows:Array.isArray(row.failedRows)?row.failedRows.filter(Number.isSafeInteger):undefined})),
    failures:b.diagnostic?.failures?.map(f=>({test:code(f.test),method:code(f.method),exception:code(f.exception)}))};
}
// Only structured fields leave the per-worktree Git directory. Do not copy agent prose or raw logs.
export function collect(r,s,stats={},usage={}){
  const sources=[],builds=[],work=[],logs=[];
  function source(name,f){
    const data=regular(f);
    sources.push({name,bytes:data.length,sha256:hash(data)});
    return data;
  }
  source('workflow-state.json',statePath(r));
  for(const name of fs.readdirSync(r.dir).sort()){
    if(!/^(?:maven-[\da-f-]{36}\.(?:json|log)|work-[\da-f-]{36}\.jsonl)$/.test(name)) continue;
    const raw=source(name,path.join(r.dir,name));
    if(name.endsWith('.log')) logs.push({name,bytes:raw.length});
    else if(name.endsWith('.jsonl')) work.push({name,records:jsonLines(raw).map(x=>({group:code(x.group),at:Number(x.at),digest:sha(x.digest)}))});
    else builds.push({name,...projectBuild(JSON.parse(raw))});
  }
  const eventFile=path.join(r.common,'pipeline-'+r.name+'.jsonl');
  const events=stat(eventFile)?jsonLines(regular(eventFile)).filter(e=>r.runId?e.runId===r.runId:e.base===s.baseSha)
    .map(e=>Object.fromEntries(Object.entries(pick(e,eventFields)).map(([k,v])=>[k,typeof v==='number'?v:code(v)]))):[];
  const tasks=(s.completedBatches??[]).flatMap(b=>s.batches?.[b]??[]).map(code);
  const timings=stats.builds?.timings;
  const confirmed=usage.sessions?.filter(x=>x.role==='main'&&s.hostSessionIds?.includes(x.id)).map(x=>hash(x.id))??[];
  const report={name:r.name,runId:r.runId,commit:sha(s.mergedCommit),base:sha(s.baseSha),tasks,
    attempts:(r.history??[]).map(x=>({base:sha(x.base),target:sha(x.target),snapshot:sha(x.source),at:x.at})),
    gateRecord:stat(path.join(home(r.runId),'candidate-'+(r.generation??0)+'.json'))?
      hash(regular(path.join(home(r.runId),'candidate-'+(r.generation??0)+'.json'))):null,
    counts:{tasks:tasks.length,builds:builds.length,logs:logs.length,work:work.length,events:events.length},
    mavenMs:builds.reduce((a,b)=>a+b.elapsedMs,0),failed:builds.filter(b=>b.exitCode).length,
    timings:timings?{...numeric(timings),firstValidation:timings.firstValidation.map(numeric),
      failures:timings.failures.map(numeric)}:null,
    metrics:usage.totals?numeric(usage.totals):null,recorded:numeric(s.metrics),
    fullRuns:builds.filter(b=>b.full&&b.environment.mode==='cold').length,
    regression:code(s.coldReceipt?.type)??(s.coldReceipt?'green':null),baselineProof:sha(s.coldReceipt?.proofHash),
    host:{confirmed,source:code(usage.source),reason:code(usage.reason),...numeric(pick(usage,'asOf queueMs wallMs reviewMs finalReviewMs deliveryMs uncached cacheRate')),
      main:numeric(usage.roles?.main),child:numeric(usage.roles?.child)},
    gates:Object.fromEntries(['strict','regression','reviewA','reviewB'].map(k=>[k,sha(s.gates?.[k])])),
    acceptance:s.acceptance?.items?.map(i=>({id:code(i.id),kind:code(i.kind)})),reviews:numeric(s.reviewRounds)};
  for(const item of s.acceptance?.items??[]){
    const receipt=s.acceptance.evidence?.[item.id]?.data?.receipt;
    if(receipt&&!builds.some(b=>b.name===receipt)) refuse('missing-evidence');
  }
  if(s.coldReceipt&&(!builds.some(b=>b.name===s.coldReceipt.name)||
     !sources.some(x=>x.name===s.coldReceipt.name&&x.sha256===s.coldReceipt.hash))) refuse('missing-cold-receipt');
  return {report,sources,builds,logs,work,events};
}
export function verifyArchive(r,dir=path.join(home(r.runId),'archive')){
  directory(dir);
  const manifest=path.join(dir,'manifest.json');
  const digest=hash(regular(manifest)),m=read(manifest);
  if(m.version!==1||m.runId!==r.runId||m.commit!==r.commit||r.archiveDigest&&r.archiveDigest!==digest)
    refuse('archive-mismatch');
  const data={};
  for(const key of ['report','sources','builds','logs','work','events']){
    const f=path.join(dir,key+'.json'),raw=regular(f);
    if(m.files[key]?.sha256!==hash(raw)||m.files[key].bytes!==raw.length) refuse('archive-corrupt');
    data[key]=JSON.parse(raw);
  }
  const {report}=data;
  if(report.runId!==r.runId||report.commit!==r.commit||report.tasks.length!==report.counts.tasks||
    ['builds','logs','work','events'].some(k=>data[k].length!==report.counts[k])||
    data.sources.length!==1+data.builds.length+data.logs.length+data.work.length||
    data.sources[0]?.sha256!==r.stateHash) refuse('archive-incomplete');
  return {digest,report,sourceHash:hash(JSON.stringify(data.sources)),bytes:Object.values(m.files).reduce((n,f)=>n+f.bytes,0)};
}
export function archive(r,data){
  const dest=path.join(home(r.runId),'archive');
  if(!stat(dest)){
    if(r.archiveDigest) refuse('archive-missing');
    const temp=directory(dest+'.'+randomUUID(),true);
    const files={};
    for(const [k,v] of Object.entries(data)){
      const f=path.join(temp,k+'.json');
      atomic(f,v);
      const bytes=regular(f);
      files[k]={bytes:bytes.length,sha256:hash(bytes)};
    }
    atomic(path.join(temp,'manifest.json'),{version:1,runId:r.runId,commit:r.commit,files,
      excluded:['raw logs and XML','free text','credentials','build output']});
    verifyArchive(r,temp);
    fs.renameSync(temp,dest);
  }
  const result=verifyArchive(r);
  if(result.sourceHash!==hash(JSON.stringify(data.sources))) refuse('sources-changed');
  return result;
}
