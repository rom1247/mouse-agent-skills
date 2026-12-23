// Offline comparison of independently confirmed ZCode samples. Never launch a task.
import fs from 'node:fs';

const projects=['Tag','JWT','Tablet','Signature'];
const versions=['4.6','4.7'];
const metrics=['wallMs','queueMs','reviewMs','finalReviewMs','deliveryMs','requests','uncached','retries'];
const present=v=>typeof v==='string'&&v.trim().length;
function series(rows,key){
  const raw=rows.map(r=>r[key]??null);
  const values=raw.filter(v=>v!==null).sort((a,b)=>a-b);
  const n=values.length;
  if(!n) return {raw};
  return {raw,min:values[0],median:(values[Math.floor((n-1)/2)]+values[Math.floor(n/2)])/2,max:values.at(-1)};
}
export function benchmark(rows){
  if(!Array.isArray(rows)) throw Error('expected-array');
  const ids=new Set(),groups=[],missing=[];
  for(const row of rows){
    if(!projects.includes(row.project)||!versions.includes(row.version)||row.source!=='zcode-off-peak'||
      !['blocked','deliverable'].includes(row.scenario)||!['blocked','merged','failed'].includes(row.outcome)||
      !['sample','base','spec','model','scope','environment'].every(k=>present(row[k]))||ids.has(row.sample)||
      metrics.some(k=>row[k]!=null&&(!Number.isSafeInteger(row[k])||row[k]<0)))
      throw Error('invalid-or-duplicate-sample');
    ids.add(row.sample);
  }
  for(const project of projects){
    const samples=rows.filter(r=>r.project===project);
    if(!samples.length) missing.push(project);
    for(const scenario of new Set(samples.map(r=>r.scenario))){
      const cohort=samples.filter(r=>r.scenario===scenario);
      const fixed=r=>JSON.stringify([r.base,r.spec,r.model,r.scope,r.environment]);
      if(new Set(cohort.map(fixed)).size!==1) throw Error('incomparable-'+project+'-'+scenario);
      for(const version of versions){
        const all=cohort.filter(r=>r.version===version);
        const complete=all.filter(r=>r.outcome==='merged'&&scenario==='deliverable'&&metrics.every(k=>r[k]!=null));
        const expected=scenario==='blocked'?all.filter(r=>r.outcome==='blocked'&&present(r.reason)):complete;
        if(expected.length<3) missing.push([project,scenario,version].join('/'));
        const stats=items=>Object.fromEntries(metrics.map(k=>[k,series(items,k)]));
        groups.push({project,scenario,version,count:all.length,expected:expected.length,
          outcomes:all.map(r=>r.outcome),all:stats(all),delivered:stats(complete)});
      }
    }
  }
  return {groups,missing,coverageComplete:!missing.length};
}
if(import.meta.main){
  const report=benchmark(JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'')));
  console.log(JSON.stringify(report,null,2));
  if(report.missing.length) process.exitCode=1;
}
