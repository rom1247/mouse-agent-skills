import fs from 'node:fs';
import path from 'node:path';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fields} from './executor.mjs';

const assets=new Map(['index.html','board.css','board.js'].map(name=>[
  name==='index.html'?'/':'/'+name,fs.readFileSync(new URL('../assets/'+name,import.meta.url))
]));
const roots=new Set();
const args=process.argv.slice(2);
let port=0, once=false;
function addRoot(dir) {
  const common=execFileSync('git',['-C',dir,'rev-parse','--path-format=absolute','--git-common-dir'],
    {encoding:'utf8',stdio:'pipe'}).trim();
  roots.add(fs.realpathSync(common));
}
for (let i=0;i<args.length;i++) {
  if (args[i]==='--port') port=Number(args[++i]);
  else if (args[i]==='--json') once=true;
  else if (args[i]==='--repo' && args[i+1]) addRoot(args[++i]);
  else throw Error('dashboard.mjs [--repo <path>]... [--port <number>] [--json]');
}
if (!roots.size) addRoot('.');
if (!Number.isInteger(port)||port<0||port>65535) throw Error('invalid-port');

function read(file,id,repo) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=100; PRAGMA trusted_schema=OFF; BEGIN');
    const row=db.prepare('SELECT data FROM run WHERE id=1').get();
    if (!row) return;
    const state=JSON.parse(row.data);
    let status=state.state, reason=state.reason;
    if (status==='running' && Number.isInteger(state.pid)) {
      try { process.kill(state.pid,0); }
      catch (e) { if (e.code==='ESRCH') { status='paused'; reason='interrupted'; } }
    }
    const attempts=[];
    for (const {data} of db.prepare('SELECT data FROM attempts ORDER BY seq').iterate()) {
      const a=JSON.parse(data);
      const {seq,task,phase,started,ended,reason,executor,model,recheck}=a;
      const tokens=Object.fromEntries(Object.keys(fields).map(key=>[key,a.tokens?.[key] ?? null]));
      attempts.push({seq,task,phase,started,ended,reason,executor,model,recheck,tokens,
        verified:a.verified?.length,issues:a.findings?.length});
    }
    const {change,branch,stage,completed,total,tasks,started,updated,engine,delivery,commit,request,active,retryAt}=state;
    return {id,repo,change,branch,stage,completed,total,tasks,started,updated,engine,delivery,commit,request,
      active:active && {task:active.task,phase:active.phase,started:active.started,recheck:active.recheck},
      state:status,reason,retryAt,attempts};
  } finally { db.close(); }
}

function snapshot() {
  const runs=[];
  let errors=0, index=0;
  for (const common of roots) {
    index++;
    const dir=path.join(common,'worktrees');
    if (!fs.existsSync(dir)) continue;
    const repo=path.basename(common)==='.git'?path.basename(path.dirname(common)):path.basename(common);
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      if (!entry.isDirectory()) continue;
      const file=path.join(dir,entry.name,'pipeline.sqlite');
      try {
        if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) continue;
        const run=read(file,index+'-'+entry.name,repo);
        if (run) runs.push(run);
      } catch { errors++; }
    }
  }
  return {time:Date.now(),repositories:roots.size,errors,runs};
}

if (once) console.log(JSON.stringify(snapshot()));
else {
  const host='127.0.0.1';
  const server=createServer((request,response)=>{
    const {method,url,headers}=request;
    response.setHeader('Cache-Control','no-store');
    response.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
    response.setHeader('X-Content-Type-Options','nosniff');
    if (headers.host!==host+':'+server.address().port || headers['sec-fetch-site']==='cross-site' ||
        (headers.origin && headers.origin!=='http://'+headers.host)) return response.writeHead(403).end();
    if (method!=='GET') return response.writeHead(405).end();
    try {
      if (url==='/api/runs') return response.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(snapshot()));
      if (!assets.has(url)) return response.writeHead(404).end();
      const type=url==='/'?'text/html':url.endsWith('.css')?'text/css':'text/javascript';
      response.writeHead(200,{'Content-Type':type+'; charset=utf-8'}).end(assets.get(url));
    } catch { response.writeHead(503).end(); }
  });
  server.listen(port,host,()=>console.log('http://'+host+':'+server.address().port+'/'));
}
