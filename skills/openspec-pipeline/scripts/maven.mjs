import {select,coverage} from './behavior.mjs';
import {resolveMethods,methodDigest} from './methods.mjs';
import {inputs} from './acceptance.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {git,hash,refuse} from './workspace.mjs';
import {fingerprint} from './desktop.mjs';

const helper=fileURLToPath(new URL('../../maven-mirror-switch/scripts/maven.py', import.meta.url));

const manager=fileURLToPath(new URL('../../test-environment/scripts/environment.py', import.meta.url));
const python=process.platform==='win32'?'python':'python3';
const marker='test-environment.json';
function inspectProject(){
  const script=fileURLToPath(new URL('../../test-environment/scripts/project.mjs',import.meta.url));
  if(!fs.existsSync(script)) return {status:'UNSUPPORTED',reason:'missing-project-adapter'};
  const result=spawnSync(process.execPath,[script,'detect','.'],{encoding:'utf8',windowsHide:true});
  if(result.status!==0) return {status:'REVIEW_REQUIRED',reason:'adapter-failed'};
  return JSON.parse(result.stdout);
}
export function environment(op){
  if(!['detect','prepare','status','recover','cleanup'].includes(op)) refuse('usage');
  if(!fs.existsSync(manager)) refuse('install-test-environment');
  const result=spawnSync(python,['-I',manager,op],{encoding:'utf8',windowsHide:true});
  const data=JSON.parse(result.stdout||'{}');
  if(result.status!==0) refuse(data.error??'environment-failed');
  return data;
}
export function cleanupEnvironment(root){
  if(fs.existsSync(path.join(root,'environment.json'))||fs.existsSync(path.join(root,'environment.lock'))) environment('cleanup');
}
function useLease(args,selection){
  if(!fs.existsSync(marker)||selection?.cold||!args.includes('test')) return false;
  if(fs.realpathSync(marker)!==path.resolve(marker)) refuse('invalid-adapter');
  const config=JSON.parse(fs.readFileSync(marker,'utf8').replace(/^\uFEFF/,''));
  if(config.adapter && inspectProject().status!=='READY') return false;
  const filters=args.filter(a=>a.startsWith('-Dtest='));
  if(filters.length!==1) return false;
  const classes=filters[0].slice(7).split(',').map(c=>c.split('#')[0].split('.').at(-1));
  if(!Array.isArray(config.integrationTests)||!config.integrationTests.every(c=>typeof c==='string'&&/^[\w$]+$/.test(c))) refuse('invalid-adapter');
  return classes.every(c=>config.integrationTests.includes(c));
}
function invoke(args,output,leased=false) {
  if(!fs.existsSync(helper)) refuse('install-maven-mirror-switch');
  if(leased&&!fs.existsSync(manager)) refuse('install-test-environment');
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PIPELINE_(DB|REDIS|OBSERVER)_?/i.test(key)));
  const fd=fs.openSync(output,'wx',0o600);
  let r;
  try {
    r=spawnSync(python,['-I',...(leased?[manager,'run']:[helper]),...args],
      {encoding:'utf8',windowsHide:true,env,stdio:['ignore','pipe',fd]});
  } finally { fs.closeSync(fd); }
  if(r.error||!r.stdout) refuse('maven-helper-failed');
  const result=JSON.parse(r.stdout);
  if(result.error) refuse(result.error);
  if(result.exitCode!==r.status) refuse('maven-exit-mismatch');
  process.exitCode=r.status;
  return {...result,output};
}

function reports() {
  const root=path.resolve('target/surefire-reports');
  if(!fs.existsSync(root)||fs.realpathSync(root)!==root) return [];
  return fs.readdirSync(root).filter(n=>/^TEST-.*\.xml$/.test(n)).flatMap(n=>{
    const f=path.join(root,n);
    const st=fs.lstatSync(f);
    return st.isFile()?[{file:f,mtime:st.mtimeMs,hash:hash(fs.readFileSync(f))}]:[];
  });
}

function diagnose(data) {
  if(data.exitCode===0&&!data.collectMethods) return {outcome:'pass'};
  const script=fileURLToPath(new URL('./maven-diagnostic.py',import.meta.url));
  const r=spawnSync(process.platform==='win32'?'python':'python3',['-I',script],{
    input:JSON.stringify(data),encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:32*1024*1024});
  if(r.status===0) try { return JSON.parse(r.stdout); } catch {}
  return {outcome:data.exitCode?'unknown':'pass',source:'unavailable'};
}

function classify(intent,expected,diagnostic) {
  if(diagnostic.outcome==='compile-error') return 'compile-error';
  if(intent==='mutation') return 'mutation-check';
  if(diagnostic.outcome==='pass') return intent==='red'?'unexpected-pass':'pass';
  if(intent==='unknown') return 'unknown';
  const failure=diagnostic.failures?.[0];
  if(intent==='red'&&failure&&diagnostic.assertions===1&&!diagnostic.errors&&
     expected===failure.test+'#'+failure.method+'@'+failure.exception) return 'expected-red';
  return 'unexpected-fail';
}

function brief(data,receipt){
  const {exitCode,lastSummary,elapsedMs,unchanged,classification,diagnostic}=data;
  return {exitCode,lastSummary,elapsedMs,unchanged,classification,diagnostic,environment:data.environment,verification:data.verification,receipt:path.basename(receipt)};
}

export function maven(op,args,s,dir,persist) {
  if(fs.realpathSync('.')!==fs.realpathSync(s.worktreePath)||op!=='maven-detail'&&(!fs.existsSync('pom.xml')||
    ['COMPLETED','ABORTED','SPEC_PAUSED'].includes(s.phase))) refuse('maven-workspace');
  const root=git('rev-parse','--absolute-git-dir').trim();
  const prefix=path.join(root,'maven-'+randomUUID());
  if(op==='maven-detail'){
    if(args.length!==1||!/^maven-[a-f0-9-]{36}\.json$/.test(args[0])) refuse('usage');
    const file=path.join(root,args[0]);
    if(!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) refuse('missing-receipt');
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!data.diagnostic){
      const output=file.slice(0,-5)+'.log';
      if(!fs.lstatSync(output,{throwIfNoEntry:false})?.isFile()) refuse('missing-log');
      data.diagnostic=diagnose({...data,output,xml:[]});
    }
    return {...brief(data,file),intent:data.intent,expected:data.expected,reason:data.reason,
      reports:data.xml?.length,source:data.source,commandDigest:data.commandDigest};
  }
  let selection;
  if(op==='verify-behavior'){
    if(args.length!==2) refuse('usage');
    selection=select(s,...args);
    selection.tests=resolveMethods(selection.tests);
    const grouped=new Map();
    for(const {method} of selection.tests){
      const [cls,name]=method.split('#');
      grouped.set(cls,[...(grouped.get(cls)??[]),name]);
    }
    selection.selector=[...grouped].map(([cls,names])=>cls+'#'+names.join('+')).join(',');
    op='maven-brief';
    args=['--intent='+(selection.phase==='refactor'?'green':selection.phase),'test','-Dtest='+selection.selector];
  }
  let intent='unknown',expected;
  if(op==='maven-brief'){
    if(args[0]?.startsWith('--intent=')) intent=args.shift().slice(9);
    if(args[0]?.startsWith('--expect=')) expected=args.shift().slice(9);
    if(args.some(a=>/^--(intent|expect)=/.test(a))) refuse('misplaced-build-option');
    if(!['unknown','red','green','mutation','regression'].includes(intent)||expected&&intent!=='red') refuse('usage');
  }
  if(op==='maven-init') {
    if(args.some(a=>!['--skip-git','--recover'].includes(a))) refuse('usage');
    s.buildEnvironment={executionMode:'blocked',reason:'preflight-incomplete',offlineVerified:false};
    persist();
    const env=invoke(['auto',...args],prefix+'.log');
    s.buildEnvironment={...env,checkedAt:Date.now()};
    persist();
    return {...env,testEnvironment:inspectProject()};
  }
  const env=s.buildEnvironment;
  if((!env?.offlineVerified&&env?.reason!=='compile')||!(/^[a-f0-9]{64}$/.test(env.fingerprint))) refuse('maven-preflight-required');
  if(!args.length) refuse('usage');
  const timeout=args[0].startsWith('--timeout=')?[args.shift()]:[];
  if(op==='maven-check') {
    const name=args.shift();
    if(!/^maven-[a-f0-9-]{36}\.json$/.test(name)||!args.length) refuse('usage');
    const file=path.join(root,name);
    if(!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) refuse('missing-receipt');
    const r=JSON.parse(fs.readFileSync(file,'utf8'));
    const mapping=!r.full||!r.verification?.methodDigest||s.behaviors&&
      methodDigest(resolveMethods(Object.values(s.behaviors).flatMap(b=>b.tests)))===r.verification.methodDigest;
    const valid=mapping&&(!r.full||!r.cases||r.cases.length===r.lastSummary?.[0]&&r.cases.every(row=>row[2]==='pass'))&&
      (!fs.existsSync(marker)||r.environment?.mode==='cold')&&
      !r.verification?.issues?.length&&r.exitCode===0&&r.unchanged===true&&r.fingerprint===env.fingerprint&&
      r.source===fingerprint('.',dir)&&r.argsHash===hash(JSON.stringify(args))&&
      r.lastSummary?.[0]>0&&r.lastSummary[1]===0&&r.lastSummary[2]===0&&r.lastSummary[3]===0&&
      r.xml?.length>0;
    const current=new Map(reports().map(x=>[x.file,x.hash]));
    return {candidate:Boolean(valid&&r.xml.every(x=>current.has(x.file)&&current.get(x.file)===x.hash)),
      receipt:file,lastSummary:r.lastSummary};
  }
  const leased=useLease(args,selection);
  const full=args.length===1&&args[0]==='test';
  const planned=selection?.tests??(full&&s.behaviors?resolveMethods(Object.values(s.behaviors).flatMap(b=>b.tests)):null);
  if(full) cleanupEnvironment(root);
  const before=reports();
  const source=fingerprint('.',dir);
  const startedAt=Date.now();
  const result=invoke(['run','--expected',env.fingerprint,...timeout,...(env.skipGit?['--skip-git']:[]),'--',...args],prefix+'.log',leased);
  const receipt=prefix+'.json';
  const xml=reports().filter(x=>!before.some(y=>x.file===y.file&&x.mtime===y.mtime&&x.hash===y.hash));
  const data={...result,argsHash:hash(JSON.stringify(args)),at:Date.now(),source,unchanged:source===fingerprint('.',dir),xml};
  data.startedAt=startedAt;
  const log=fs.readFileSync(result.output,'utf8');
  const spring=[...log.matchAll(/Started [\w.$]+ in ([\d.]+) seconds \(process running/g)];
  const mysql=[...log.matchAll(/Container mysql:[\w.-]+ started in PT([\d.]+)S/g)];
  const flyway=[...log.matchAll(/Successfully applied .*?execution time (\d+):([\d.]+)/g)];
  const ms=matches=>Math.round(matches.reduce((n,m)=>n+Number(m[1]),0)*1000);
  data.startup={springStarts:spring.length,springMs:ms(spring),mysqlStarts:mysql.length,mysqlMs:ms(mysql),
    flywayMs:Math.round(flyway.reduce((n,m)=>n+Number(m[1])*60+Number(m[2]),0)*1000)};
  data.wallMs=data.at-startedAt;
  data.environment??={mode:'cold'};
  const migrations='src/main/resources/db/migration';
  if(fs.existsSync(migrations)&&fs.realpathSync(migrations)===path.resolve(migrations)){
    const files=fs.readdirSync(migrations,{withFileTypes:true}).filter(f=>f.isFile()&&f.name.endsWith('.sql')).map(f=>f.name).sort();
    data.environment.migrations=hash(JSON.stringify(files.map(f=>[f,hash(fs.readFileSync(path.join(migrations,f)))])));
  }
  data.full=full;
  data.change=s.changeName;
  data.base=s.baseSha;
  data.inputs=inputs(s);
  data.collectMethods=Boolean(full||selection||s.behaviors||Object.keys(data.inputs).length);
  data.dispatch=s.inFlight?.dispatch;
  data.groups=s.inFlight?.groups;
  data.intent=intent;
  data.expected=expected;
  data.diagnostic=diagnose(data);
  data.cases=data.diagnostic.cases;
  delete data.diagnostic.cases;
  data.toolchain=env.portableFingerprint;
  data.skipGit=Boolean(env.skipGit);
  if(data.exitCode&&data.diagnostic.source&&data.diagnostic.source!=='unavailable') data.diagnosedAt=Date.now();
  data.rows=data.diagnostic.rows;
  delete data.diagnostic.rows;
  data.methods=data.diagnostic.methods;
  delete data.diagnostic.methods;
  data.classification=classify(intent,expected,data.diagnostic);
  if(selection||full&&s.behaviors){
    const tests=planned;
    const phase=selection?.phase??'regression';
    const issues=coverage(tests,data.rows,phase);
    if(selection&&data.lastSummary?.[0]!==tests.reduce((sum,t)=>sum+t.rows,0)) issues.push('unexpected-count');
    if(phase==='red'&&(!data.exitCode||data.diagnostic.outcome!=='assertion-failure'||
      data.diagnostic.assertions!==tests.reduce((sum,t)=>sum+t.red.failures,0))) issues.push('unexpected-red');
    data.verification={phase,issues,methodDigest:methodDigest(tests),behaviors:selection?.names??Object.keys(s.behaviors),
      digest:hash(JSON.stringify(s.behaviors)),scenarios:[...new Set(tests.flatMap(t=>t.scenarios))]};
    if(issues.length||!data.unchanged){
      data.classification='unverified';
      if(!data.exitCode) process.exitCode=1;
    }else if(phase==='red'&&data.exitCode&&data.diagnostic.outcome==='assertion-failure'){
      data.classification='expected-red';
    }
  }
  fs.writeFileSync(receipt,JSON.stringify(data)+'\n',{flag:'wx'});
  if(op==='maven-brief') return brief(data,receipt);
  return {...result,receipt,reportCount:xml.length,unchanged:data.unchanged};
}
