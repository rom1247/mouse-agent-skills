import {evidenceMethod} from './methods.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {hash,refuse} from './workspace.mjs';

const text=x=>typeof x==='string'&&x.trim().length>0;
const id=x=>typeof x==='string'&&/^AC-[A-Z0-9-]+$/.test(x);
function read(root,file){
  if(!text(file)||/[:\\\0\r\n]/.test(file)||file.split('/').some(p=>!p||/^(\.|\.\.|\.git)$/i.test(p))) refuse('invalid-evidence-path');
  const full=path.resolve(root,file);
  if(!fs.lstatSync(full,{throwIfNoEntry:false})?.isFile()||fs.realpathSync(full)!==full) refuse('missing-evidence-file');
  return fs.readFileSync(full);
}
function sources(root,dir){
  const inputs=['AGENTS.md','CLAUDE.md','openspec/config.yaml',...['tasks','proposal','design','explore'].map(n=>dir+n+'.md')];
  // 入口不变时，专项约束也可能已修改。只纳入规则文档，忽略技能和安装记录。
  function addRules(relative){
    const folder=path.resolve(root,relative);
    if(!fs.existsSync(folder)) return;
    if(fs.realpathSync(folder)!==folder) refuse('invalid-rules-path');
    for(const name of fs.readdirSync(folder).sort()){
      const file=relative+'/'+name;
      const info=fs.lstatSync(path.join(root,file));
      if(info.isSymbolicLink()) refuse('invalid-rules-path');
      if(info.isDirectory()) addRules(file);
      else if(/\.md$/i.test(name)) inputs.push(file);
    }
  }
  addRules('.agents/rules');
  const specs=path.join(root,dir,'specs');
  if(fs.existsSync(specs)){
    if(fs.realpathSync(specs)!==path.resolve(specs)) refuse('invalid-spec-path');
    for(const d of fs.readdirSync(specs).sort()) inputs.push(dir+'specs/'+d+'/spec.md');
  }
  return hash(JSON.stringify(inputs.map(f=>{
    if(f!==dir+'tasks.md'&&!fs.existsSync(path.join(root,f))) return [f,null];
    let content=read(root,f).toString('utf8').replace(/\r\n/g,'\n');
    if(f===dir+'tasks.md') content=content.replace(/^([ \t]*[-*+]\s+)\[[xX ]\]/gm,'$1[ ]');
    return [f,hash(content)];
  })));
}

function boundDigest(root,dir,plan,checkIds=true){
  const tasks=read(root,dir+'tasks.md').toString('utf8');
  const declared=new Set(tasks.match(/\bAC-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g)??[]);
  if(checkIds&&[...declared].some(k=>!plan.items.some(a=>a.id===k))) refuse('missing-criterion');
  return hash(JSON.stringify([sources(root,dir),plan.review,plan.items]));
}

function valid(plan,s){
  if(!text(plan?.review)||!Array.isArray(plan.items)) return false;
  const seen=new Set();
  for(const a of plan.items){
    if(!id(a?.id)||seen.has(a.id)||!text(a.source)||!text(a.expected)||
      !['migration','test','manual'].includes(a.kind)||!Object.hasOwn(s.batches??{},a.group)||
      !a.tasks?.length||!Array.isArray(a.tasks)||!a.tasks.every(t=>s.batches[a.group].includes(t))||
      !Array.isArray(a.files)||!a.files.length||!a.files.every(text)) return false;
    if(a.kind==='migration'&&(!text(a.from)||!text(a.to)||a.from===a.to)) return false;
    seen.add(a.id);
  }
  return true;
}
export function prepare(s,dir,plan){
  if(!valid(plan,s)) refuse('invalid-criteria');
  const {review,items}=plan;
  const digest=boundDigest('.',dir,plan);
  if(s.acceptance?.digest!==digest){
    if(s.acceptance?.items?.some(old=>!items.some(a=>a.id===old.id))&&s.acceptance.digest===boundDigest('.',dir,s.acceptance,false))
      refuse('criterion-removed');
    if(s.acceptance&&s.deliveryCheckpoint) refuse('frozen-criteria');
    s.acceptance={review,items,digest,evidence:{}};
  }
  return {digest,items:items.length};
}

function verify(root,gitDir,s,a,e){
  if(!text(e?.actual)) refuse('missing-observation');
  if(a.kind==='migration'&&(e.from!==a.from||e.to!==a.to||!text(e.seed)||!text(e.preserved)||e.validated!==true))
    refuse('migration-evidence');
  const signatures=a.files.map(f=>hash(read(root,f)));
  if(a.kind==='manual'){
    if(!text(e.steps)) refuse('missing-walkthrough');
  }else{
    if(!text(e.receipt)||!/^maven-[a-f0-9-]{36}\.json$/.test(e.receipt)||!text(e.method)) refuse('missing-receipt');
    const raw=read(gitDir,e.receipt);
    const r=JSON.parse(raw);
    if(r.verification?.issues?.length||a.kind==='migration'&&r.environment?.mode==='task'||
      r.change!==s.changeName||r.base!==s.baseSha||r.exitCode!==0||r.unchanged!==true||
      r.fingerprint!==s.buildEnvironment?.fingerprint||!r.fingerprint||!r.xml?.length||
      !(r.lastSummary?.[0]>0)||r.lastSummary.length!==4||r.lastSummary.slice(1).some(n=>n!==0)||
      !evidenceMethod(root,e.method,r.methods)||!a.files.every((f,i)=>r.inputs?.[f]===signatures[i]))
      refuse('unverified-receipt');
    signatures.push(hash(raw));
  }
  return hash(JSON.stringify([s.acceptance.digest,a.id,signatures,e]));
}
export function status(root,dir,gitDir,s){
  const p=s.acceptance;
  try{
    if(!valid(p,s)||p.digest!==boundDigest(root,dir,p))
      return {ready:false,reason:'review-criteria'};
    const missing=[];
    for(const a of p.items){
      const proof=p.evidence?.[a.id];
      try{
        if(!proof||proof.signature!==verify(root,gitDir,s,a,proof.data)) missing.push(a.id);
      }catch{missing.push(a.id);}
    }
    return {ready:!missing.length,missing};
  }catch{return {ready:false,reason:'review-criteria'};}
}
export function inputs(s){
  const files=new Set(s.acceptance?.items?.flatMap(a=>a.files));
  const result=Object.create(null);
  for(const f of files) try{result[f]=hash(read('.',f));}catch{} // Future batches may not exist yet.
  return result;
}
export function prove(s,dir,gitDir,data){
  if(status('.',dir,gitDir,s).reason) refuse('review-criteria');
  const a=s.acceptance.items.find(a=>a.id===data.id);
  if(!a) refuse('unknown-criterion');
  const signature=verify('.',gitDir,s,a,data);
  s.acceptance.evidence[a.id]={data,signature};
  return {recorded:a.id};
}
export function requireEvidence(s,dir,gitDir,groups){
  const check=status('.',dir,gitDir,s);
  if(check.reason) refuse(check.reason);
  if(!check.ready&&s.acceptance.items.some(a=>check.missing.includes(a.id)&&(!groups||groups.includes(a.group))))
    refuse('missing-acceptance');
}
