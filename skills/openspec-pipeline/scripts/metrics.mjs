import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {git,hash} from './workspace.mjs';

export function confirmedSessions(digests){
  if(!digests?.length) return [];
  let index;
  try{
    index=new DatabaseSync(path.join(os.homedir(),'.zcode/v2/tasks-index.sqlite'),{readOnly:true});
    const found=new Map();
    for(const {session_id:id} of index.prepare('SELECT session_id FROM off_peak_tasks WHERE session_id IS NOT NULL').iterate())
      found.set(hash(id),id);
    return digests.every(d=>found.has(d))?digests.map(d=>found.get(d)):[];
  }catch{return [];}
  finally{index?.close();}
}

function union(intervals){
  let end=0,total=0;
  for(const [a,b] of intervals.sort((x,y)=>x[0]-y[0])){
    if(!a||!b||b<a) return null;
    total+=Math.max(0,b-Math.max(a,end));
    end=Math.max(end,b);
  }
  return total;
}

// Explicit host IDs only. Never search prompts or infer ownership by time.
export function metrics(state,ids){
  const missing={source:'unavailable',reason:'host-data-incompatible'};
  if(state.mode!=='idle') return {...missing,reason:'not-idle'};
  if(!ids.length) return {...missing,reason:'no-confirmed-session'};
  if(!ids.length||ids.some(id=>!/^sess_[a-f0-9-]{36}$/.test(id))) return {...missing,reason:'invalid-session'};
  let db,index;
  try {
    const home=path.join(os.homedir(),'.zcode');
    const main=fs.realpathSync(git('worktree','list','--porcelain','-z').split('\0')[0].slice(9));
    db=new DatabaseSync(path.join(home,'cli/db/db.sqlite'),{readOnly:true});
    index=new DatabaseSync(path.join(home,'v2/tasks-index.sqlite'),{readOnly:true});
    const sessions=[],intervals=[],seen=new Set(),totals={requests:0,retries:0,input:0,cache:0,output:0,peak:0};
    const events=path.join(git('rev-parse','--path-format=absolute','--git-common-dir').trim(),'pipeline-'+state.changeName+'.jsonl');
    const history=fs.existsSync(events)?fs.readFileSync(events,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];
    const lines=new Set();
    const calls=new Set(),byDispatch=Object.create(null);
    const activity=id=>byDispatch[id]??={requests:0,peak:0,retries:0,uncached:0,modelMs:0,
      mainRequests:0,childRequests:0,reads:0,repeatedReads:0,debugReads:0};
    const children=new Set(),readKeys=new Set();
    const dispatches=[...(state.workHistory??[]),state.inFlight].filter(x=>['code','repair'].includes(x?.operation));
    const coding={full:0,partial:0,chars:0,repeatedLineChars:0,unmappedChars:0,matchedReads:0,otherJavaOutput:0};
    let queueMs=0;
    for(const id of new Set(ids)){
      const task=index.prepare('SELECT workspace_path,prompt,queued_at,started_at,ended_at FROM off_peak_tasks WHERE session_id=?').get(id);
      if(!task||![main,fs.realpathSync('.')].includes(fs.realpathSync(task.workspace_path))||
         !task.prompt.split(/\s+/).includes(state.changeName)||!task.started_at) return {...missing,reason:'unverified-session'};
      intervals.push([task.started_at,task.ended_at]);
      queueMs+=task.started_at-task.queued_at;
      for(const row of db.prepare('SELECT id,parent_id FROM session WHERE id=? OR parent_id=?').all(id,id)){
        if(row.id===id&&row.parent_id) return missing;
        if(row.parent_id) children.add(row.id);
        if(seen.has(row.id)) continue;
        seen.add(row.id);
        const usage=db.prepare("SELECT count(*) requests,sum(retry_count) retries,sum(input_tokens) input,sum(cache_read_input_tokens) cache,sum(output_tokens) output,max(input_tokens) peak FROM model_usage WHERE session_id=? AND query_source!='session_title'").get(row.id);
        if(!usage.requests||Object.values(usage).some(v=>!Number.isSafeInteger(v))) return missing;
        const timing=db.prepare("SELECT sum(duration_ms) modelMs,max(duration_ms) longestMs FROM model_usage WHERE session_id=? AND query_source!='session_title'").get(row.id);
        const tools={lookups:0,empty:0,detail:0,javaReadChars:0,fullJava:0,partialJava:0};
        for(const {data,time_created} of db.prepare("SELECT data,time_created FROM part WHERE session_id=? AND json_extract(data,'$.type')='tool'").iterate(row.id)){
          const {tool,state:s}=JSON.parse(data);
          const command=s.input?.command??s.input?.file_path??'';
          const callKey=hash(JSON.stringify([tool,command]));
          if(command&&calls.has(callKey)) tools.repeated=(tools.repeated??0)+1;
          if(command) calls.add(callKey);
          const debug=tool==='Bash'&&/openspec-pipeline[\\/]scripts.*\.(mjs|py)/.test(command)&&/\b(cat|rg|grep|sed|Get-Content)\b/i.test(command);
          if(debug) tools.debugReads=(tools.debugReads??0)+1;
          const output=s.output??s.error??'';
          const window=dispatches.find(d=>time_created>=d.startedAt&&time_created<=(d.closedAt??Date.now()));
          const dispatch=row.parent_id&&window;
          if(window&&(tool==='Read'||debug)){
            const group=activity(window.dispatch);
            if(debug) group.debugReads++;
            else{
              group.reads++;
              const key=hash(JSON.stringify([window.dispatch,command,s.input.offset,s.input.limit,output]));
              if(readKeys.has(key)) group.repeatedReads++;
              readKeys.add(key);
            }
          }
          if(dispatch&&tool==='Bash'&&command.includes('.java')) coding.otherJavaOutput+=Array.from(output).length;
          if(tool==='Read'&&command.endsWith('.java')){
            if(dispatch){
              const file=command.replaceAll('\\','/');
              coding.chars+=Array.from(output).length;
              coding[s.input.limit||s.input.offset?'partial':'full']++;
              if(dispatch.index?.files?.some(f=>file===f||file.endsWith('/'+f))) coding.matchedReads++;
              for(const line of output.split('\n')){
                const match=line.match(/^\s*(\d+)\t(.*)$/);
                if(!match){coding.unmappedChars+=line.length;continue;}
                const key=JSON.stringify([file,match[1],match[2]]);
                if(lines.has(key)) coding.repeatedLineChars+=Array.from(match[2]).length;
                lines.add(key);
              }
            }
            tools.javaReadChars+=Array.from(output).length;
            tools[s.input.limit||s.input.offset?'partialJava':'fullJava']++;
          }
          if(['Read','Bash'].includes(tool)&&/maven-[\da-f-]+\.log|surefire-reports/.test(command)){
            tools.lookups++;
            if(!output||output==='(Bash completed with no output)') tools.empty++;
          }
          if(tool==='Bash'&&command.includes('maven-detail ')) tools.detail++;
        }
        sessions.push({id:row.id,role:row.parent_id?'child':'main',...usage,...timing,tools});
        for(const key of Object.keys(totals)) totals[key]=key==='peak'?Math.max(totals.peak,usage.peak):totals[key]+usage[key];
      }
      if(!seen.has(id)) return missing;
    }

    const selected=history.filter(e=>(state.runId?e.runId===state.runId:e.base===state.baseSha)&&
      intervals.some(([a,b])=>e.at>=a&&e.at<=(b??Date.now())));
    if(state.requireOverlap && intervals.some(([a,b])=>!selected.some(e=>e.at>=a&&e.at<=(b??Date.now()))))
      return {...missing,reason:'session-outside-run'};
    const phases=Object.create(null);
    for(const id of seen){
      for(const row of db.prepare("SELECT started_at,input_tokens,cache_read_input_tokens,output_tokens,retry_count,duration_ms FROM model_usage WHERE session_id=? AND query_source!='session_title'").iterate(id)){
        const flight=dispatches.find(d=>row.started_at>=d.startedAt&&row.started_at<=(d.closedAt??Date.now()));
        if(flight){
          const item=activity(flight.dispatch);
          item[children.has(id)?'childRequests':'mainRequests']++;
          item.requests++;
          item.peak=Math.max(item.peak,row.input_tokens);
          item.retries+=row.retry_count;
          item.uncached+=row.input_tokens-row.cache_read_input_tokens;
          item.modelMs+=row.duration_ms;
        }
        const phase=selected.findLast(e=>e.at<=row.started_at)?.phase??'before-first-event';
        const entry=phases[phase]??={requests:0,input:0,cache:0,output:0};
        entry.requests++;
        entry.input+=row.input_tokens;
        entry.cache+=row.cache_read_input_tokens;
        entry.output+=row.output_tokens;
      }
    }
    const elapsed=(phase,last=false)=>{
      const e=selected[last?'findLast':'find'](e=>e.phase===phase);
      return e?union(intervals.filter(([a])=>a<=e.at).map(([a,b])=>[a,Math.min(b??e.at,e.at)])):null;
    };
    totals.modelMs=sessions.reduce((n,x)=>n+x.modelMs,0);
    totals.longestMs=Math.max(...sessions.map(x=>x.longestMs));
    return {source:'zcode-off-peak',asOf:Date.now(),coding,phases,sessions,totals,roles:roleTotals(sessions),uncached:totals.input-totals.cache,
      cacheRate:totals.input?totals.cache/totals.input:null,queueMs,wallMs:union(intervals),
      byDispatch,reviewMs:elapsed('CODE_REVIEW_PASSED'),finalReviewMs:elapsed('CODE_REVIEW_PASSED',true),
      deliveryMs:state.mergedCommit?elapsed('COMPLETED'):null};
  }catch{return missing;}
  finally{db?.close();index?.close();}
}

export function roleTotals(sessions){
  const roles={main:{},child:{}};
  for(const item of sessions){
    const out=roles[item.role];
    for(const key of ['requests','input','cache','output','modelMs','retries'])
      out[key]=(out[key]??0)+(item[key]??0);
    out.peak=Math.max(out.peak??0,item.peak??0);
    out.uncached=out.input-out.cache;
  }
  return roles;
}
