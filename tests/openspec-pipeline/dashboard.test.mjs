import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const script=fileURLToPath(new URL('../../skills/openspec-pipeline/scripts/dashboard.mjs',import.meta.url));
test('dashboard reads several stores without exposing prompts, absolute paths or commands',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'board '));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  const args=[script];
  for (const repo of ['one','two']) {
    const root=path.join(dir,repo);
    execFileSync('git',['init','-q',root]);
    args.push('--repo',root);
    const store=path.join(root,'.git/worktrees/example');
    fs.mkdirSync(store,{recursive:true});
    const db=new DatabaseSync(path.join(store,'pipeline.sqlite'));
    db.exec('CREATE TABLE run(id INTEGER PRIMARY KEY,data TEXT);CREATE TABLE attempts(seq INTEGER PRIMARY KEY,data TEXT)');
    db.prepare('INSERT INTO run VALUES(1,?)').run(JSON.stringify({state:'paused',change:repo,
      completed:['1'],total:2,report:'private path',owner:'private owner',findings:['private review']}));
    db.prepare('INSERT INTO attempts VALUES(1,?)').run(JSON.stringify({task:'1',seq:1,
      tokens:{input:100},evidence:'private log',model:'test-model',findings:['private filename']}));
    db.close();
  }
  const snap=JSON.parse(execFileSync(process.execPath,[...args,'--json'],{encoding:'utf8',stdio:'pipe'}));
  assert.equal(snap.runs.length,2);
  assert.equal(snap.runs[0].attempts[0].tokens.input,100);
  assert.equal(snap.runs[0].attempts[0].tokens.output,null);
  assert.doesNotMatch(JSON.stringify(snap),/private/);
  const child=spawn(process.execPath,args,{windowsHide:true});
  try {
    const [line]=await once(child.stdout,'data',{signal:AbortSignal.timeout(8000)});
    const url=String(line).trim();
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal((await fetch(url)).status,200);
    assert.equal((await fetch(url+'board.js')).status,200);
    assert.equal((await fetch(url+'api/runs',{method:'POST'})).status,405);
    assert.equal((await fetch(url+'api/runs',{headers:{Origin:'https://example.org'}})).status,403);
    assert.equal((await fetch(url+'runner.mjs')).status,404);
    const data=await (await fetch(url+'api/runs')).json();
    assert.deepEqual(data.runs,snap.runs);
  } finally {
    child.kill();
    await once(child,'exit');
  }
});

test('dashboard renders, filters, switches usage views and sends one notification per transition',async ()=>{
  const elements=new Map(), notifications=[];
  const getElementById=id=>{
    if (!elements.has(id)) elements.set(id,{value:'',querySelector:()=>null});
    return elements.get(id);
  };
  const runs=['one','<two>'].map((change,id)=>({
    change,id:String(id),repo:'demo',branch:'pipeline/sample',stage:'work',engine:'claude',
    state:id?'paused':'running',total:2,tasks:['1','2'],completed:['1'],started:1000,
    attempts:[{task:'1',model:'example-model',started:2000,ended:4000,reason:'passed',tokens:{input:23}}]
  }));
  let refresh;
  const ctx={document:{getElementById},AbortSignal,setInterval:fn=>refresh=fn,
    fetch:async()=>({ok:true,json:async()=>({runs,time:5000,repositories:1,errors:0})}),
    Notification:class {
      static requestPermission(){return Promise.resolve('granted');}
      constructor(title){notifications.push(title);}
    }};
  ctx.window=ctx;
  vm.runInNewContext(fs.readFileSync(path.join(path.dirname(script),'../assets/board.js'),'utf8'),ctx);
  await new Promise(resolve=>setImmediate(resolve));
  const el=getElementById;
  assert.match(el('details').innerHTML,/50%/);
  assert.match(el('runs').innerHTML,/&lt;two&gt;/);
  el('filter').value='attention';
  el('filter').onchange();
  assert.doesNotMatch(el('runs').innerHTML,/>one</);
  el('details').onclick({target:{dataset:{tab:'2'}}});
  assert.match(el('details').innerHTML,/example-model/);
  await el('notify').onclick();
  runs[0].state='done';
  await refresh();
  await refresh();
  assert.equal(notifications.length,1);
  runs.length=0;
  await refresh();
  assert.match(el('details').innerHTML,/等待第一条流水线/);
});
