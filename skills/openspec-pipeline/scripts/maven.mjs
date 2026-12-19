import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {git,hash,refuse} from './workspace.mjs';
import {fingerprint} from './desktop.mjs';

const helper=fileURLToPath(new URL('../../maven-mirror-switch/scripts/maven.py', import.meta.url));

function invoke(args,output) {
  if(!fs.existsSync(helper)) refuse('install-maven-mirror-switch');
  const fd=fs.openSync(output,'wx',0o600);
  let r;
  try {
    r=spawnSync(process.platform==='win32'?'python':'python3',['-I',helper,...args],
      {encoding:'utf8',windowsHide:true,stdio:['ignore','pipe',fd]});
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

export function maven(op,args,s,dir,persist) {
  if(!fs.existsSync('pom.xml')||fs.realpathSync('.')!==fs.realpathSync(s.worktreePath)||
    ['COMPLETED','ABORTED','SPEC_PAUSED'].includes(s.phase)) refuse('maven-workspace');
  const root=git('rev-parse','--absolute-git-dir').trim();
  const prefix=path.join(root,'maven-'+randomUUID());
  if(op==='maven-init') {
    if(args.some(a=>!['--skip-git','--recover'].includes(a))) refuse('usage');
    s.buildEnvironment={executionMode:'blocked',reason:'preflight-incomplete',offlineVerified:false};
    persist();
    const env=invoke(['auto',...args],prefix+'.log');
    s.buildEnvironment={...env,checkedAt:Date.now()};
    persist();
    return env;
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
    const valid=r.exitCode===0&&r.unchanged===true&&r.fingerprint===env.fingerprint&&
      r.source===fingerprint('.',dir)&&r.argsHash===hash(JSON.stringify(args))&&
      r.lastSummary?.[0]>0&&r.lastSummary[1]===0&&r.lastSummary[2]===0&&r.lastSummary[3]===0&&
      r.xml?.length>0;
    const current=new Map(reports().map(x=>[x.file,x.hash]));
    return {candidate:Boolean(valid&&r.xml.every(x=>current.has(x.file)&&current.get(x.file)===x.hash)),
      receipt:file,lastSummary:r.lastSummary};
  }
  const before=reports();
  const source=fingerprint('.',dir);
  const result=invoke(['run','--expected',env.fingerprint,...timeout,...(env.skipGit?['--skip-git']:[]),'--',...args],prefix+'.log');
  const receipt=prefix+'.json';
  const xml=reports().filter(x=>!before.some(y=>x.file===y.file&&x.mtime===y.mtime&&x.hash===y.hash));
  const data={...result,argsHash:hash(JSON.stringify(args)),at:Date.now(),source,unchanged:source===fingerprint('.',dir),xml};
  fs.writeFileSync(receipt,JSON.stringify(data)+'\n',{flag:'wx'});
  return {...result,receipt,reportCount:xml.length,unchanged:data.unchanged};
}
