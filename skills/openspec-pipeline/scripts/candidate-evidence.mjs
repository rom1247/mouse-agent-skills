// Shared by initial and refreshed native runs. Legacy JSON alone never proves a gate.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {validator} from './pipeline.mjs';
import {hash,refuse} from './workspace.mjs';
import {atomic,read,stat,regular,load} from './runs.mjs';
import {ledger,gates,proofMap as map,environmentRisks} from './diagnostics.mjs';
import {verifyDiff} from './baseline.mjs';
import {fingerprint} from './desktop.mjs';
import {requireEvidence} from './acceptance.mjs';
import {checklist} from './work.mjs';
import {maven} from './maven.mjs';
import {deliveryCheck} from './delivery-check.mjs';

const text=value=>typeof value==='string'&&value.trim().length>0;
function strict(s){
  const [cmd,...args]=validator(s.changeName);
  const result=spawnSync(cmd,args,{windowsHide:true,encoding:'utf8'});
  if(result.error||result.status!==0) refuse('spec-invalid');
  return hash(result.stdout);
}
function requireComplete(s,dir,r){
  const done=new Set(s.completedBatches.flatMap(b=>s.batches?.[b]??[]));
  const tasks=checklist(dir);
  if(!tasks.size||[...tasks].some(([id,checked])=>!checked||!done.has(id))||
     s.envBlockedTasks?.length||Object.keys(s.deferredGroups??{}).length) refuse('incomplete-work');
  requireEvidence(s,dir,r.dir);
}
function verifyCold(r,s,dir,digest,recovery){
  const p=s.coldReceipt;
  if(!/^maven-[a-f0-9-]{36}\.json$/.test(p?.name)||
     p.digest!==digest||p.map!==hash(JSON.stringify(s.behaviors??{}))) refuse('cold-regression-required');
  const raw=regular(path.join(r.dir,p.name));
  const receipt=JSON.parse(raw);
  if(hash(raw)!==p.hash||receipt.base!==r.base||receipt.source!==digest||receipt.change!==r.name||
     !receipt.full||receipt.environment?.mode!=='cold'||s.behaviors&&receipt.verification?.digest!==p.map||
     !recovery&&p.type!=='baseline-diff'&&!maven('maven-check',[p.name,'test'],s,dir).candidate) refuse('cold-regression-required');
  if(p.type==='baseline-diff') verifyDiff(s,p,receipt,recovery);
  return hash(JSON.stringify(p));
}
const needsMaven=s=>Boolean(s.behaviors||fs.existsSync('pom.xml')||fs.existsSync('test-environment.json'));

export function candidateGate(s,dir,input){
  const r=load(s.runId);
  if(r.generation!==s.generation||s.inFlight||s.deliveryCheckpoint||s.blocker||
     ['COMPLETED','ABORTED','SPEC_PAUSED'].includes(s.phase)||
     deliveryCheck(r.main,s,s.deliveryPolicy==='review'||s.requireDelivery||s.delivery?.authorized===false).deliveryStatus==='BLOCKED') refuse('invalid-phase');
  const digest=fingerprint('.',dir);
  if(input?.digest!==digest) refuse('review-outdated');
  const file=ledger(r),gate=input.gate;
  const data=stat(file)?read(file):{runId:r.runId,generation:r.generation,base:r.base};
  if(data.base!==r.base||data.runId!==s.runId||data.generation!==r.generation) refuse('ledger-mismatch');
  if(data.proofs?.reviewA?.passed===false||data.proofs?.reviewB?.passed===false){
    if(!['reviewA','reviewB'].includes(gate)) refuse('repair-required');
  }
  if(data.lastInput===hash(JSON.stringify(input))&&s.phase===data.lastPhase&&s.digest===digest&&
     data.map===map(s)&&gate!=='regression') return {gate,digest,phase:s.phase,repeated:true};
  if(gate==='spec'){
    if(!text(input.evidence)) refuse('missing-review');
    data.spec={digest,evidence:hash(input.evidence),at:Date.now(),strict:strict(s)};
    delete data.proofs;
    s.phase=s.completedBatches.length?'APPLYING':'REVIEW_PASSED';
    delete s.coldReceipt;
    s.gates={};
  }else{
    if(!data.spec||!gates.includes(gate)) refuse('review-spec-first');
    requireComplete(s,dir,r);
    if(gate==='strict'){
      if(environmentRisks('.').length) refuse('shared-service');
      data.proofs={strict:strict(s)};
      data.digest=digest;
      data.map=map(s);
      s.phase='APPLIED';
      s.gates={};
    }else{
      if(!data.proofs?.strict||data.digest!==digest||data.map!==map(s)) refuse('strict-required');
      if(gate==='regression'){
        if(!needsMaven(s)&&!text(input.evidence)) refuse('missing-regression');
        data.proofs.regression=needsMaven(s)?verifyCold(r,s,dir,digest,false):hash(input.evidence);
        delete data.proofs.reviewA;
        delete data.proofs.reviewB;
        s.gates={strict:digest};
        s.phase='REGRESSION_PASSED';
      }else{
        if(!data.proofs.regression||!text(input.dispatch)||!text(input.evidence)||typeof input.passed!=='boolean')
          refuse('missing-review');
        const other=gate==='reviewA'?'reviewB':'reviewA';
        if(data.proofs[other]?.dispatch===input.dispatch.trim()) refuse('independent-review-required');
        if(data.proofs[gate]?.passed===false) refuse('repair-required');
        if(input.inheritA){
          if(gate!=='reviewB'||!input.passed||!data.priorA||data.priorA.dispatch===input.dispatch.trim()||
            data.repair?.digest!==digest||!text(input.equivalence)||data.proofs.reviewA) refuse('inheritance-not-proven');
          data.proofs.reviewA={...data.priorA,parent:data.repair.parent,equivalence:hash(input.equivalence),link:data.previous};
          s.gates.reviewA=digest;
        }
        data.proofs[gate]={dispatch:input.dispatch.trim(),evidence:hash(input.evidence),passed:input.passed,
          at:Date.now(),parent:data.repair?.parent,range:data.repair?.changed};
        s.phase=data.proofs[other]?.passed&&input.passed?'CODE_REVIEW_PASSED':'REGRESSION_PASSED';
      }
    }
    if(input.passed===false) delete s.gates[gate];
    else s.gates[gate]=digest;
  }
  if(fingerprint('.',dir)!==digest) refuse('workspace-changed');
  data.lastInput=hash(JSON.stringify(input));
  data.lastPhase=s.phase;
  data.at=Date.now();
  atomic(file,data);
  s.digest=digest;
  return {gate,digest,phase:s.phase};
}

export function checkCandidate(r,s,dir,recovery){
  if(!stat(ledger(r))) refuse('candidate-unverified');
  const d=read(ledger(r));
  if(d.runId!==r.runId||d.generation!==r.generation||d.base!==r.base||d.digest!==s.digest||
    d.map!==map(s)||!d.spec||gates.some(g=>!d.proofs?.[g])||
    !d.proofs.reviewA.passed||!d.proofs.reviewB.passed||d.proofs.reviewA.dispatch===d.proofs.reviewB.dispatch)
    refuse('candidate-unverified');
  if(needsMaven(s)&&verifyCold(r,s,dir,d.digest,recovery)!==d.proofs.regression) refuse('candidate-unverified');
}

export function advance(s,dir){
  const r=load(s.runId),file=ledger(r);
  if(s.inFlight||s.deliveryCheckpoint||s.blocker||!stat(file)) refuse('unverified');
  const d=read(file),digest=fingerprint('.',dir);
  if(d.digest!==digest||d.base!==r.base||d.runId!==r.runId||d.generation!==r.generation||
    d.map!==map(s)||!d.spec||!d.proofs?.strict) refuse('strict-required');
  requireComplete(s,dir,r);
  if(d.proofs.regression&&needsMaven(s)&&verifyCold(r,s,dir,digest,false)!==d.proofs.regression) refuse('cold-regression-required');
  s.digest=digest;
  s.gates=Object.fromEntries(gates.filter(g=>d.proofs[g]&&d.proofs[g].passed!==false).map(g=>[g,digest]));
  s.phase=!s.gates.regression?'APPLIED':s.gates.reviewA&&s.gates.reviewB?'CODE_REVIEW_PASSED':'REGRESSION_PASSED';
  if(s.phase==='CODE_REVIEW_PASSED') checkCandidate(r,s,dir,false);
  return {phase:s.phase,digest,missing:gates.filter(g=>!s.gates[g])};
}
