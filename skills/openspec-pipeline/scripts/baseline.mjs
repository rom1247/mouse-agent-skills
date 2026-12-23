import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {hash,git,refuse} from './workspace.mjs';
import {atomic,home,load,read,regular,real,identity,inventory,stat} from './runs.mjs';
import {environmentRisks} from './diagnostics.mjs';
import {maven} from './maven.mjs';
import {fingerprint} from './desktop.mjs';
import {resolveMethods,testClasses} from './methods.mjs';

function cases(r){
  const map=new Map(),summary=[0,0,0,0];
  if(!r.full||!r.unchanged||r.environment?.mode!=='cold'||!r.cases?.length||!r.xml?.length||
    r.argsHash!==hash('["test"]')||r.verification?.issues?.length) refuse('incomplete-regression');
  for(const [method,key,kind,signature] of r.cases){
    if(map.has(key)||!['pass','failure','error','skipped'].includes(kind)||!method||
      (['failure','error'].includes(kind)&&!signature)) refuse('unstable-test-identity');
    summary[0]++;
    if(kind!=='pass') summary[['pass','failure','error','skipped'].indexOf(kind)]++;
    map.set(key,{method,kind,signature});
  }
  if(JSON.stringify(summary)!==JSON.stringify(r.lastSummary)||r.exitCode!==Number(Boolean(summary[1]+summary[2]))||
     r.exitCode&&(!['test-error','assertion-failure'].includes(r.diagnostic?.outcome)||r.diagnostic?.source!=='xml'))
    refuse('incomplete-regression');
  return map;
}
export function compare(base,candidate,required,staticSkips=new Set()){
  if(!base.toolchain||!base.commandDigest||['base','commandDigest','toolchain','skipGit','executionMode']
    .some(k=>base[k]!==candidate[k])||base.environment?.migrations!==candidate.environment?.migrations)
    refuse('incomparable-baseline');
  const before=cases(base),after=cases(candidate);
  const result={green:0,existing:[],recovered:[],skipped:[]};
  for(const key of before.keys()) if(!after.has(key)) refuse('missing-baseline-case');
  const seen=new Set();
  for(const [id,item] of after){
    const old=before.get(id);
    seen.add(item.method);
    if(item.kind==='pass'){
      result.green++;
      if(old&&old.kind!=='pass') result.recovered.push(id);
      continue;
    }
    if(required.has(item.method)||required.has(item.method.split('#')[0])) refuse('required-test-failed');
    if(!old||old.method!==item.method||old.kind!==item.kind||old.signature!==item.signature)
      refuse('new-or-changed-failure');
    if(item.kind==='skipped'){
      if(!item.signature&&!staticSkips.has(item.method)) refuse('unknown-skip');
      result.skipped.push(id);
    }else result.existing.push(id);
  }
  for(const name of required) if(name.includes('#')&&!seen.has(name)) refuse('required-test-missing');
  if(!result.green||!result.skipped.length&&!result.existing.length) refuse('no-baseline-needed');
  return result;
}

function policy(s,extra){
  const classes=testClasses();
  const tests=Object.values(s.behaviors??{}).flatMap(b=>b.tests);
  if(!tests.length||!Array.isArray(extra)||extra.some(x=>typeof x!=='string'||!/^[\w.$]+#[\w$]+$/.test(x)))
    refuse('required-scope-missing');
  const required=new Set(resolveMethods([...tests,...extra.map(method=>({method}))],classes).map(t=>t.method));
  const changed=new Set([...git('diff','--name-only','--no-renames','-z',s.baseSha).split('\0'),
    ...git('ls-files','--others','--exclude-standard','-z').split('\0')].filter(Boolean));
  if([...changed].some(f=>/^(?:\.mvn\/|src\/test\/resources\/|test-environment\.json|pom\.xml)/.test(f)))
    refuse('test-configuration-changed');
  const staticSkips=new Set();
  for(const entries of classes.values()) for(const {file,name} of entries){
    if(changed.has(file)){required.add(name);continue;}
    const source=regular(path.resolve(file)).toString().replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,'');
    for(const m of source.matchAll(/^\s*@(?:org\.junit\.)?(?:Ignore|Disabled)\b(?:\([^)]*\))?\s*(?:@Test\s*)?(?:public\s+)?void\s+(\w+)\s*\(/gm))
      staticSkips.add(name+'#'+m[1]);
  }
  return {required,staticSkips};
}

function matchReports(root,r){
  for(const item of r.xml??[]){
    const file=path.resolve(root,'target','surefire-reports',path.basename(item.file));
    if(file!==item.file||hash(regular(file))!==item.hash) refuse('stale-report');
  }
}
function evidence(s){
  return path.join(home(s.runId),'diff-'+(s.generation??0)+'.json');
}
export function verifyDiff(s,p,receipt,recovery=false){
  const file=evidence(s);
  if(hash(regular(file))!==p.proofHash) refuse('baseline-proof-changed');
  const d=read(file);
  if(d.runId!==s.runId||d.base!==s.baseSha||d.source!==p.digest||d.receipt!==p.hash||d.map!==p.map||
    d.environment!==s.buildEnvironment?.fingerprint||d.receiptName!==p.name||s.zeroSkipped&&d.result.skipped.length)
    refuse('stale-baseline');
  const saved=path.join(home(s.runId),d.baselineName);
  if(!/^base-[a-f0-9-]{36}\.json$/.test(d.baselineName)||hash(regular(saved))!==d.baselineHash) refuse('stale-baseline');
  if(!recovery){
    matchReports('.',receipt);
    const {required,staticSkips}=policy(s,d.extra);
    const result=compare(read(saved),receipt,required,staticSkips);
    if(JSON.stringify(result)!==JSON.stringify(d.result)) refuse('stale-baseline');
  }
  return d.result;
}
export function baseline(s,dir,input){
  const r=load(s.runId),name=input?.receipt;
  if(!/^maven-[a-f0-9-]{36}\.json$/.test(name)||s.inFlight||s.deliveryCheckpoint||
    !input.scopeReview?.trim()||input.isolated!==true||environmentRisks('.').length) refuse('baseline-preconditions');
  const src=path.join(r.dir,name),raw=regular(src),c=read(src);
  const map=hash(JSON.stringify(s.behaviors??{}));
  if(c.base!==r.base||c.change!==r.name||c.source!==fingerprint('.',dir)||!c.toolchain||
    c.verification?.digest!==map||c.fingerprint!==s.buildEnvironment?.fingerprint||!c.lastSummary?.slice(1).some(Boolean))
    refuse('stale-candidate');
  cases(c);
  matchReports('.',c);
  const {required,staticSkips}=policy(s,input.affected);
  if(s.zeroSkipped&&c.lastSummary[3]) refuse('skip-forbidden');
  for(const [method,,kind] of c.cases)
    if(kind!=='pass'&&(required.has(method)||required.has(method.split('#')[0]))) refuse('required-test-failed');
  const id=randomUUID(),root=path.join(path.dirname(r.root),'.baseline-'+id);
  const manifest=path.join(home(r.runId),'baseline-'+id+'.json');
  const entry={id,root,base:r.base,runId:r.runId,step:'creating'};
  atomic(manifest,entry);
  git('worktree','add','--detach','-q',root,r.base);
  const cwd=real('.');
  let base;
  try{
    process.chdir(root);
    entry.identity=identity(root);
    entry.step='testing';
    atomic(manifest,entry);
    if(environmentRisks(root).length||stat('target')||git('rev-parse','HEAD').trim()!==r.base)
      refuse('unsafe-baseline');
    const state={changeName:r.name,worktreePath:root,baseSha:r.base,phase:'APPLIED'};
    const env=maven('maven-init',c.skipGit?['--skip-git']:[],state,dir,()=>{});
    if(!env.offlineVerified||env.portableFingerprint!==c.toolchain) refuse('incomparable-baseline');
    const result=maven('maven-brief',['--intent=regression','test'],state,dir);
    base=read(path.join(git('rev-parse','--absolute-git-dir').trim(),result.receipt));
    matchReports(root,base);
    entry.files=[...inventory(root)];
    entry.step='tested';
    atomic(manifest,entry);
  }finally{process.chdir(cwd);process.exitCode=0;}
  const result=compare(base,c,required,staticSkips);
  if(c.source!==fingerprint('.',dir)||hash(regular(src))!==hash(raw)) refuse('workspace-changed');
  matchReports('.',c);
  const baselineName='base-'+id+'.json',saved=path.join(home(r.runId),baselineName);
  const {cases:rows,full,unchanged,environment,argsHash,toolchain,commandDigest,skipGit,executionMode,lastSummary,exitCode}=base;
  atomic(saved,{base:r.base,cases:rows,full,unchanged,environment:{mode:environment.mode,migrations:environment.migrations},
    argsHash,toolchain,commandDigest,skipGit,executionMode,lastSummary,exitCode,elapsedMs:base.elapsedMs,
    diagnostic:{source:base.diagnostic.source,outcome:base.diagnostic.outcome},xml:base.xml.map(x=>x.hash)});
  const file=evidence(s);
  atomic(file,{runId:r.runId,base:r.base,source:c.source,receipt:hash(raw),receiptName:name,environment:c.fingerprint,
    map,baselineName,baselineHash:hash(regular(saved)),extra:input.affected,scope:hash(input.scopeReview),result});
  s.coldReceipt={name,digest:c.source,map,hash:hash(raw),type:'baseline-diff',proofHash:hash(regular(file))};
  entry.step='retained';
  atomic(manifest,entry);
  if(identity(root)===entry.identity&&git('-C',root,'rev-parse','HEAD').trim()===r.base&&
    !git('-C',root,'status','--porcelain','--ignored','--untracked-files=all','-z').split('\0').filter(Boolean)
      .some(line=>!line.startsWith('!! target/')||!entry.files.some(([f])=>f===line.slice(3)))&&
    entry.files.every(([f])=>/^target\/(classes|test-classes|surefire-reports|maven-status|generated-(test-)?sources)\//.test(f))&&
    JSON.stringify([...inventory(root)])===JSON.stringify(entry.files)){
    git('worktree','remove',root);
    entry.step='cleaned';
    atomic(manifest,entry);
  }
  return {type:'baseline-diff',receipt:name,result,baselineMs:base.elapsedMs,cleanup:entry.step,manifest:path.basename(manifest)};
}
