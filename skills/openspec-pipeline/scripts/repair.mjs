import fs from 'node:fs';
import path from 'node:path';
import {hash,git,refuse} from './workspace.mjs';
import {atomic,load,read,regular,stat,home} from './runs.mjs';
import {ledger,proofMap} from './diagnostics.mjs';
import {fingerprint} from './desktop.mjs';
import {requireEvidence} from './acceptance.mjs';
import {resolveMethods} from './methods.mjs';
import {coverage} from './behavior.mjs';

function snapshot(dir){
  const paths=git('ls-files','--cached','--others','--exclude-standard','-z').split('\0').filter(Boolean);
  const files={},checks={};
  for(const f of new Set(paths)){
    if(f===dir+'workflow-state.json'||f===dir+'pipeline-report.md'||!stat(f)) continue;
    const raw=regular(path.resolve(f));
    files[f]=hash(raw)+':'+stat(f).mode;
    if(/(^|\/)src\/test\/.*\.(java|kt)$/.test(f))
      checks[f]=raw.toString().split(/\r?\n/).filter(l=>/assert|verify|expect|status\(|@(?:Ignore|Disabled|Test)|assume/i.test(l)).map(l=>hash(l.trim()));
  }
  return {files,checks};
}
const safe=f=>typeof f==='string'&&!/[:\\\r\n]/.test(f)&&!f.split('/').some(p=>!p||p.startsWith('.'))&&
  !/(workflow-state\.json|pipeline-report\.md)$/.test(f);
export function repair(op,s,dir,input){
  const r=load(s.runId),digest=fingerprint('.',dir);
  const record=ledger(r);
  if(s.deliveryCheckpoint||!stat(record)||!input?.dispatch?.trim()||!/^[\w.-]{1,128}$/.test(input.dispatch))
    refuse('repair-input');
  const file=path.join(home(r.runId),'repair-'+hash([s.generation,input.dispatch].join(':'))+'.json');
  const data=read(record);
  if(op==='repair-begin'){
    if(s.inFlight&&s.inFlight.operation==='repair'&&s.inFlight.dispatch===input.dispatch)
      return s.inFlight;
    if(s.inFlight||s.phase!=='REGRESSION_PASSED'||data.digest!==digest||data.map!==proofMap(s)||
       !data.proofs?.regression||!data.proofs.reviewA||!data.proofs.reviewB||
       ![data.proofs.reviewA,data.proofs.reviewB].some(x=>x.passed===false)||
       !Array.isArray(input.files)||!input.files.length||!input.files.every(safe)||!input.reason?.trim()) refuse('repair-not-ready');
    const round=Math.max(s.reviewRounds?.code??0,data.round??0)+1;
    if(round>2) refuse('repair-limit');
    const start={operation:'repair',dispatch:input.dispatch,round,files:input.files,digest,startedAt:Date.now()};
    if(stat(file)){
      const saved=read(file);
      if(saved.start.digest!==digest||saved.start.round!==round||saved.close) refuse('repair-reused');
      s.inFlight=saved.start;
    }else{
      atomic(file,{start,reason:hash(input.reason),before:snapshot(dir),parent:data});
      s.inFlight=start;
    }
    s.reviewRounds={...s.reviewRounds,code:round};
    return s.inFlight;
  }
  const old=read(file);
  if(old.close&&!s.inFlight&&old.close.digest===digest) return old.close;
  if(s.inFlight?.operation!=='repair'||s.inFlight.dispatch!==input.dispatch||op!=='repair-check'&&input.digest!==digest||
     old.start.digest!==s.inFlight.digest||old.start.round!==s.reviewRounds.code) refuse('repair-mismatch');
  const after=snapshot(dir),before=old.before;
  const changed=[...new Set([...Object.keys(before.files),...Object.keys(after.files)])].filter(f=>before.files[f]!==after.files[f]);
  if(!changed.length||changed.some(f=>!old.start.files.includes(f))) refuse('repair-scope');
  const risks=changed.filter(f=>JSON.stringify(before.checks[f])!==JSON.stringify(after.checks[f]));
  const assertions=risks.map(file=>{
    const prev=before.checks[file]??[],next=after.checks[file]??[];
    return {file,before:prev.length,after:next.length,
      removed:prev.filter(h=>!next.includes(h)),added:next.filter(h=>!prev.includes(h))};
  });
  if(op==='repair-check') return {digest,changed,assertions,reviewRequired:risks.length>0};
  if(risks.length&&(!input.assertionReview?.trim()||!input.reviewer?.trim()||input.reviewer===input.dispatch))
    refuse('assertion-review-required');
  const names=Object.keys(s.behaviors??{}).filter(n=>s.behaviors[n].files.some(f=>changed.includes(f)));
  const affected=changed.some(f=>!names.some(n=>s.behaviors[n].files.includes(f)))?Object.keys(s.behaviors??{}):names;
  let retest;
  if(fs.existsSync('pom.xml')||s.behaviors){
    if(!/^maven-[a-f0-9-]{36}\.json$/.test(input.receipt)) refuse('repair-retest');
    const raw=regular(path.join(r.dir,input.receipt)),b=JSON.parse(raw);
    const tests=resolveMethods(affected.flatMap(n=>s.behaviors[n].tests));
    if(b.source!==digest||b.base!==r.base||b.change!==r.name||b.at<old.start.startedAt||!b.unchanged||
      b.fingerprint!==s.buildEnvironment?.fingerprint||b.exitCode!==0||!b.xml?.length||b.verification?.issues?.length||
      !b.lastSummary?.[0]||b.lastSummary.slice(1).some(Boolean)||!tests.length&&!b.full||
      coverage(tests,b.rows).length) refuse('repair-retest');
    retest=hash(raw);
  }else if(!input.evidence?.trim()) refuse('repair-retest');
  requireEvidence(s,dir,r.dir);
  if(fingerprint('.',dir)!==digest) refuse('workspace-changed');
  const close={digest,round:old.start.round,changed,risks,assertions,affected,retest,parent:old.start.digest,
    decision:hash(JSON.stringify([input.assertionReview,input.reviewer,input.evidence]))};
  atomic(file,{...old,close});
  const inherit=old.parent.proofs.reviewA?.passed&&risks.length===0&&changed.every(f=>f.startsWith('src/main/java/')&&
    old.before.files[f]&&after.files[f]&&names.some(n=>s.behaviors[n].files.includes(f)));
  atomic(record,{runId:r.runId,generation:r.generation,base:r.base,spec:old.parent.spec,round:close.round,
    repair:close,priorA:inherit?old.parent.proofs.reviewA:undefined,previous:hash(regular(file))});
  (s.workHistory??=[]).push({...s.inFlight,closedAt:Date.now(),digest});
  delete s.inFlight;
  delete s.coldReceipt;
  s.gates={};
  s.digest=digest;
  s.phase='APPLIED';
  return close;
}
