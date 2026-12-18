// Opt-in Claude StopFailure hook. No model calls, no global hooks, no arbitrary resume commands.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {identity,queueOrca} from './progress.mjs';
import {databasePath,hash,refuse,Refusal} from './workspace.mjs';
import {inspect} from './desktop.mjs';
import {resetAt} from './quota.mjs';

async function main(op,name,key,...extra) {
  const origin=identity(process.env);
  if(!origin||process.env.PIPELINE_RUNNING||!/^[\w-]+$/.test(name??'')||extra.length) refuse('unbound');
  const db=databasePath(),file=path.join(path.dirname(db),'quota-watch.json');
  const stateFile='openspec/changes/'+name+'/workflow-state.json';
  const binding=hash(JSON.stringify([origin.id,origin.cli,name,fs.realpathSync('.')]));
  const read=()=>JSON.parse(fs.readFileSync(file,'utf8'));
  function write(state) {
    const tmp=file+'.'+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify(state),{flag:'wx'});
    fs.renameSync(tmp,file);
    return state;
  }
  function snapshot() {
    const check=inspect(name,'normal');
    const raw=fs.readFileSync(stateFile,'utf8');
    const state=JSON.parse(raw);
    if(state.mode!=='normal'||check.root!==fs.realpathSync('.')||!check.digest||
        ['done','await-confirmation','resolve-blocker','handoff'].includes(check.action)||
        ['PAUSED','BLOCKED','FINISHED'].includes(state.executionStatus)) refuse('inactive');
    return hash(raw+check.digest);
  }
  if(op==='arm') {
    snapshot();
    if(fs.existsSync(file)&&read().status==='waiting') refuse('already-waiting');
    return write({binding,status:'armed'});
  }
  const record=read();
  if(record.binding!==binding) refuse('unbound');
  if(op==='status') return record;
  if(op==='cancel') return write({binding,status:'cancelled'});
  if(op==='hook') {
    const event=JSON.parse(fs.readFileSync(0,'utf8'));
    if(record.status!=='armed'||event.hook_event_name!=='StopFailure'||event.error!=='rate_limit'||
       fs.realpathSync(event.cwd)!==fs.realpathSync('.')) refuse('unmatched');
    const retryAt=resetAt(event);
    if(!retryAt) return write({binding,status:'unknown-reset'});
    const id=randomUUID();
    write({binding,status:'waiting',retryAt,id,digest:snapshot()});
    const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'wait',name,id],
      {detached:true,windowsHide:true,stdio:'ignore'});
    child.unref();
    return {retryAt};
  }
  if(!['wait','restart'].includes(op)||record.status!=='waiting'||(op==='wait'&&record.id!==key)) refuse('inactive');
  while(Date.now()<record.retryAt) {
    await delay(Math.min(record.retryAt-Date.now(),30000));
    if(read().id!==record.id) return {status:'cancelled'};
  }
  const claim=file+'.'+record.id+'.claim';
  fs.writeFileSync(claim,'',{flag:'wx'});
  try {
    if(read().id!==record.id) return {status:'cancelled'};
    if(snapshot()!==record.digest) return write({binding,status:'changed'});
    write({binding,status:'sending'});
    await queueOrca(origin,'执行 openspec-pipeline '+name+'。额度恢复后仅在核实原任务已停、无其他写入者后从原生断点继续，保留原交付策略，勿重新接力。');
    return write({binding,status:'queued'});
  } catch(e) { write({binding,status:'inspect-required'}); throw e; }
  finally { fs.unlinkSync(claim); }
}
try { console.log(JSON.stringify(await main(...process.argv.slice(2)))); }
catch(e) { console.log(JSON.stringify({error:e instanceof Refusal?e.message:'watch-unavailable'}));process.exitCode=1; }
