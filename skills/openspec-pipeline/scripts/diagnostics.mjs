import fs from 'node:fs';
import path from 'node:path';
import {git,hash} from './workspace.mjs';
import {home,read,stat,regular} from './runs.mjs';

export const ledger=r=>path.join(home(r.runId),'candidate-'+(r.generation??0)+'.json');
export const proofMap=s=>hash(JSON.stringify([s.behaviors,s.batches,s.acceptance,s.completedBatches]));
export const gates=['strict','regression','reviewA','reviewB'];

export function environmentRisks(root){
  if(!stat(path.join(root,'pom.xml'))) return [];
  const risks=[];
  const files=git('-C',root,'ls-files','-z','--cached','--others','--exclude-standard','--','src/test/resources','test-environment.json')
    .split('\0').filter(f=>/(?:application|bootstrap).*?\.(?:properties|ya?ml)$|^test-environment\.json$/i.test(f));
  for(const f of new Set(files)){
    const file=path.resolve(root,f);
    if(!stat(file)) continue;
    const lines=regular(file).toString().split(/\r?\n/);
    for(const [i,line] of lines.entries()){
      const t=line.replace(/\s*#.*$/,'');
      if(/(?:\b(?:host|addresses|servers?|url|uri|endpoint|brokers)\s*[:=]|:\/\/)/i.test(t)&&
        /\b(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+\b/.test(t))
        risks.push({code:'shared-service',path:f,line:i+1});
    }
  }
  return risks;
}

export function diagnostics(root,s,live,digest){
  const blockers=live.deliveryStatus==='HELD'?[]:[...(live.deliveryBlockers??[])];
  const missing=[];
  let verifiedPhase=s.phase;
  if(s.runId&&!s.deliveryCheckpoint&&!['ABORTED','COMPLETED'].includes(s.phase)){
    blockers.push(...environmentRisks(root));
    const required=['APPLIED','REGRESSION_PASSED','CODE_REVIEW_PASSED'].includes(s.phase);
    let data;
    try{if(stat(ledger(s))) data=read(ledger(s));}catch{blockers.push({code:'invalid-ledger'});}
    if(s.digest&&digest!==s.digest&&!s.inFlight) blockers.push({code:'digest-changed'});
    if(required){
      const valid=data?.runId===s.runId&&data.generation===s.generation&&data.spec&&data.base===s.baseSha&&data.digest===digest&&data.map===proofMap(s);
      for(const g of gates){
        if(!valid||!data.proofs?.[g]||data.proofs[g].passed===false||s.gates?.[g]!==digest) missing.push(g);
      }
      if((s.behaviors||stat(path.join(root,'pom.xml')))&&!missing.includes('regression')){
        const p=s.coldReceipt;
        let ok=false;
        try{
          const gitDir=git('-C',root,'rev-parse','--absolute-git-dir').trim();
          ok=p?.digest===digest&&/^maven-[a-f0-9-]{36}\.json$/.test(p.name)&&hash(JSON.stringify(p))===data.proofs.regression&&
            hash(regular(path.join(gitDir,p.name)))===p.hash;
        }catch{}
        if(!ok) missing.push('regression');
      }
      const applied=live.acceptance?.ready!==false&&Object.keys(s.batches??{}).length>0&&
        Object.keys(s.batches).every(k=>s.completedBatches?.some(id=>String(id)===k))&&!s.envBlockedTasks?.length&&
        !Object.keys(s.deferredGroups??{}).length;
      verifiedPhase=!applied?'APPLYING':missing.includes('strict')||missing.includes('regression')?'APPLIED':
        missing.length?'REGRESSION_PASSED':'CODE_REVIEW_PASSED';
      if(s.phase!=='APPLIED'&&(missing.includes('regression')||missing.includes('strict')))
        blockers.push({code:'regression-unverified'});
      if(s.phase==='CODE_REVIEW_PASSED'){
        if(missing.length) blockers.push({code:'missing-gates',gates:missing});
        if(!s.deliveryFiles?.length) blockers.push({code:'missing-delivery-files'});
        else for(const field of ['unlisted','missing']) if(live[field]?.length)
          blockers.push({code:'delivery-'+field,paths:live[field]});
        if((s.behaviors||stat(path.join(root,'pom.xml')))&&missing.includes('regression'))
          blockers.push({code:'cold-regression-required'});
      }
    }
  }
  const steps=new Set();
  for(const b of blockers){
    b.stage??=b.code==='shared-service'?'environment':/regression|gates|ledger|digest/.test(b.code)?'validation':'delivery';
    b.scope??=b.path??s.changeName;
    b.recovery??=b.stage==='environment'?'prepare-local-environment':b.stage==='validation'?'revalidate':'check-delivery';
    if(b.code==='BASE_CHANGED'&&live.refresh?.eligible) steps.add('finalize.mjs refresh-base '+s.runId);
    else if(b.code==='shared-service') steps.add('prepare-local-environment');
    else if(['missing-gates','regression-unverified','cold-regression-required','digest-changed'].includes(b.code)) steps.add('revalidate');
    else steps.add(b.code);
  }
  return {recordedPhase:s.phase,verifiedPhase,blockers,missingGates:missing,nextActions:[...steps],
    action:[...steps][0]??'continue',generation:s.generation??0};
}
