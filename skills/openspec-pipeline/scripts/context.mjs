import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {git,hash,refuse} from './workspace.mjs';

const format=2, extractor=1;
function candidate(f){
  return !/[:\\\r\n]/.test(f)&&!f.startsWith('openspec/changes/')&&
    !f.split('/').some(p=>!p||p.startsWith('.')||['node_modules','target','build'].includes(p))&&
    /(?:^|\/)(?:AGENTS\.md|CLAUDE\.md|pom\.xml|build\.gradle(?:\.kts)?|package\.json|[^/]+\.(?:java|kt|ts|py)|V[\w.]+__[^/]+\.sql)$/.test(f);
}
function locations(){
  const [root,dir,common]=git('rev-parse','--path-format=absolute','--show-toplevel','--absolute-git-dir','--git-common-dir')
    .trimEnd().split(/\r?\n/).map(p=>fs.realpathSync(p));
  if(root!==fs.realpathSync('.')) refuse('repository-root-required');
  return {dir,common};
}
function cache(file,base){
  try{
    if(!fs.lstatSync(file).isFile()) return {};
    const x=JSON.parse(fs.readFileSync(file,'utf8'));
    if(x.base===base&&x.format===format&&x.extractor===extractor&&hash(JSON.stringify(x.entries))===x.checksum) return x.entries;
  }catch{}
  return {};
}
function write(file,base,entries,links={}){
  const tmp=file+'.'+randomUUID();
  fs.writeFileSync(tmp,JSON.stringify({format,extractor,base,entries,links,linksHash:hash(JSON.stringify(links)),checksum:hash(JSON.stringify(entries))}),{flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
}

// Only return identifier tokens and line ranges. Ambiguous declarations fall back to source search.
export function symbols(src){
  const clean=src.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    s=>s.replace(/[^\n]/g,' '));
  const out=[];
  const declarations=/^[ \t]*(?:(?:public|protected|private|static|final|default|synchronized|abstract)\s+)*(?!return\b|throw\b|new\b)(?:[\w$.[\]<>?,]+[ \t]+)+([\w$]+)\s*\(([^(){};]*)\)\s*(?:throws\s+[\w$., ]+)?\s*([;{])/gm;
  for(const m of clean.matchAll(declarations)){
    const start=clean.slice(0,m.index).split('\n').length;
    let end=start+(m[0].match(/\n/g)?.length??0);
    if(m[3]==='{'){
      let depth=1;
      for(let i=m.index+m[0].length;i<clean.length&&depth;i++){
        if(clean[i]==='{') depth++;
        if(clean[i]==='}') depth--;
        if(clean[i]==='\n') end++;
      }
      if(depth) continue;
    }
    const types=m[2].trim()?m[2].replace(/<[^<>]*>/g,'').split(',').map(p=>p.trim().split(/\s+/).at(-2)??'?'):[];
    if(types.every(t=>/^[\w$.[\]?]+$/.test(t))) out.push({name:m[1],types,start,end});
  }
  return out;
}
function purpose(f){
  if(/\.sql$/.test(f)) return 'migration';
  if(/(?:Base|Fixture|Helper|Support)\.java$/.test(f)) return 'fixture';
  if(/(?:Tests?|IT)\.java$/.test(f)) return 'test';
  if(/(?:Service|Controller|Repository)\.java$/.test(f)) return 'api';
  if(/\.md$/.test(f)) return 'rules';
  if(/(?:pom\.xml|gradle|package\.json)/.test(f)) return 'build';
  return 'source';
}
function entry(f,raw,old){
  const src=raw.toString('utf8').replace(/\r\n/g,'\n');
  const digest=hash(src);
  if(old?.digest===digest&&Array.isArray(old.symbols)) return old;
  return {digest,purpose:purpose(f),symbols:f.endsWith('.java')?symbols(src):[]};
}
const snapshot=(common,base)=>path.join(common,'pipeline-index-'+base+'.json');
export function indexProject(terms=[]){
  const {dir,common}=locations();
  const base=git('rev-parse','HEAD').trim();
  const file=path.join(dir,'pipeline-index.json');
  const shared=cache(snapshot(common,base),base);
  const local=cache(file,base);
  const old=Object.keys(local).length?local:shared;
  const entries=Object.create(null);
  let reused=0,sharedHits=0;
  for(const f of git('ls-files','-z','--cached','--others','--exclude-standard').split('\0').filter(candidate)){
    const stat=fs.lstatSync(f,{throwIfNoEntry:false});
    if(!stat?.isFile()||stat.size>2000000||fs.realpathSync(f)!==path.resolve(f)) continue;
    const item=entry(f,fs.readFileSync(f),old[f]);
    entries[f]=item;
    if(item===old[f]) reused++;
    if(item.digest===shared[f]?.digest) sharedHits++;
  }
  const changed=[...new Set([...Object.keys(old),...Object.keys(entries)])].filter(f=>old[f]!==entries[f]);
  if(changed.length||!Object.keys(local).length) write(file,base,entries);
  const matches=[],misses=[],missReasons=[];
  for(const term of terms){
    const [q,method]=term.toLowerCase().split('#');
    const hits=[];
    for(const [file,item] of Object.entries(entries)){
      const isFile=path.basename(file).toLowerCase().includes(q);
      if(method&&!isFile) continue;
      const methods=item.symbols.filter(s=>s.name.toLowerCase().includes(method??q));
      if((isFile&&!method)||methods.length) hits.push({file,digest:item.digest,purpose:item.purpose,symbols:(isFile&&!method?item.symbols:methods).slice(0,12)});
    }
    if(!hits.length){
      misses.push(term);
      missReasons.push({term,reason:method&&Object.keys(entries).some(f=>path.basename(f).toLowerCase().includes(q))?'symbol-not-indexed':'no-source-match'});
    }
    matches.push(...hits.slice(0,4));
  }
  return {file,base,entries:Object.keys(entries).length,reused,sharedHits,changed:changed.length,sample:changed.slice(0,12),
    matches:matches.slice(0,20),misses,missReasons,truncated:matches.length>20};
}
export function publish(s){
  const {common}=locations();
  const base=s.mergedCommit;
  if(s.deliveryStatus!=='MERGED'||s.deliveryCheckpoint?.step!=='verified'||s.deliveryCheckpoint.commit!==base||
    !/^[a-f0-9]{40,64}$/.test(base)||git('rev-parse','HEAD').trim()!==base) refuse('unverified-index');
  const entries=Object.create(null);
  const old=cache(snapshot(common,s.baseSha),s.baseSha);
  const blobs=git('ls-tree','-rlz',base).split('\0').map(l=>l.match(/^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t(.+)$/))
    .filter(m=>m&&Number(m[2])<=2000000&&candidate(m[3]));
  for(let i=0;i<blobs.length;i+=16){
    const batch=blobs.slice(i,i+16);
    const data=execFileSync('git',['cat-file','--batch'],{input:batch.map(m=>m[1]+'\n').join(''),maxBuffer:34*1024*1024,windowsHide:true});
    let offset=0;
    for(const [,oid,size,f] of batch){
      const end=data.indexOf(10,offset);
      if(data.toString('ascii',offset,end)!==oid+' blob '+size) refuse('invalid-blob');
      entries[f]=entry(f,data.subarray(end+1,end+1+Number(size)),old[f]);
      offset=end+2+Number(size);
    }
  }
  // Persist only verified structural fields. Never copy agent prose to the shared cache.
  const links=Object.create(null);
  try{
    const prev=JSON.parse(fs.readFileSync(snapshot(common,s.baseSha),'utf8'));
    if(prev.base===s.baseSha&&prev.linksHash===hash(JSON.stringify(prev.links))){
      for(const [id,b] of Object.entries(prev.links))
        if(b.files.every(f=>old[f]&&old[f].digest===entries[f]?.digest)) links[id]=b;
    }
  }catch{}
  if(s.coldReceipt?.map===hash(JSON.stringify(s.behaviors??{}))){
    for(const [id,b] of Object.entries(s.behaviors??{})){
      if(b.files.every(f=>entries[f])) links[id]={files:b.files,risk:b.risk,fixture:b.fixture,
        tests:b.tests.map(({method,scenarios})=>({method,scenarios}))};
    }
  }
  write(snapshot(common,base),base,entries,links);
  return {published:Object.keys(entries).length};
}
if(import.meta.main) console.log(JSON.stringify(indexProject(process.argv.slice(2))));
