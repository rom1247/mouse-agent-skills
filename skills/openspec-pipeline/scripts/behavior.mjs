import {git,hash,refuse} from './workspace.mjs';
import {symbols} from './context.mjs';
import fs from 'node:fs';
import path from 'node:path';

const token=x=>typeof x==='string'&&/^[\w.-]+$/.test(x);
const list=x=>Array.isArray(x)&&x.length>0;
const method=/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*#[A-Za-z_$][\w$]*$/;
export function validateMap(s,map){
  const tasks=new Set(Object.values(s.batches??{}).flat());
  if(!map||Array.isArray(map)||!Object.keys(map).length) refuse('invalid-behaviors');
  for(const [id,b] of Object.entries(map)){
    if(!token(id)||!list(b?.tasks)||!b.tasks.every(t=>tasks.has(t))||
      !list(b.files)||!b.files.every(f=>typeof f==='string'&&/^src\/[\w./-]+$/.test(f)&&!f.includes('..'))||
      !token(b.fixture)||!['ordinary','high','migration'].includes(b.risk)||!list(b.tests)) refuse('invalid-behavior');
    for(const t of b.tests){
      if(typeof t?.method!=='string'||!method.test(t.method)||!Number.isSafeInteger(t.rows)||t.rows<1||
        !list(t.scenarios)||!t.scenarios.every(token)) refuse('invalid-test-map');
      if(t.red!==undefined&&(!Number.isSafeInteger(t.red?.failures)||t.red.failures<1||t.red.failures>t.rows||
        !(token(t.red.exception)&&t.red.exceptions===undefined||
          t.red.exception===undefined&&list(t.red.exceptions)&&t.red.exceptions.every(x=>
            ['java.lang.AssertionError','org.opentest4j.AssertionFailedError'].includes(x))))) refuse('invalid-red');
      const indices=t.red?.failedRows;
      if(indices!==undefined&&(!Array.isArray(indices)||indices.length!==t.red.failures||
        indices.some((n,i)=>!Number.isSafeInteger(n)||n<1||n>t.rows||i>0&&n<=indices[i-1]))) refuse('invalid-red');
    }
  }
  return map;
}

export function select(s,ids,phase){
  if(!['red','green','refactor','mutation','regression'].includes(phase)) refuse('invalid-phase');
  const map=validateMap(s,s.behaviors);
  const names=ids.split(',');
  if(new Set(names).size!==names.length||names.some(n=>!Object.hasOwn(map,n))) refuse('unknown-behavior');
  const group=names.map(n=>map[n]);
  if(group.some(b=>b.fixture!==group[0].fixture||group.length>1&&b.risk!=='ordinary')) refuse('incompatible-behaviors');
  if(s.inFlight&&group.some(b=>b.tasks.some(t=>!s.inFlight.tasks.includes(t)))) refuse('outside-dispatch');
  if(phase==='red'&&group.some(b=>!b.tests.some(t=>t.red))) refuse('missing-red');
  const tests=group.flatMap(b=>b.tests).filter(t=>phase!=='red'||t.red);
  if(!tests.length||new Set(tests.map(t=>t.method)).size!==tests.length) refuse('ambiguous-selection');
  const classes=new Map();
  for(const test of tests){
    const [cls,name]=test.method.split('#');
    if(!classes.has(cls)) classes.set(cls,[]);
    classes.get(cls).push(name);
  }
  const selector=[...classes].map(([cls,names])=>cls+'#'+names.join('+')).join(',');
  return {names,phase,tests,selector,cold:group[0].risk==='migration',digest:hash(JSON.stringify(map))};
}

export function coverage(tests,rows={},phase='green'){
  const issues=[];
  if(phase==='red'&&Object.keys(rows).some(m=>!tests.some(t=>t.method===m))) issues.push('unexpected-method');
  for(const t of tests){
    const r=rows[t.method];
    if(!r||r.total!==t.rows||r.skipped||r.errors) issues.push(t.method+':coverage');
    else if(phase==='red'){
      if(r.failures!==t.red.failures||!r.exceptions?.length||r.exceptions.some(x=>!(t.red.exceptions??[t.red.exception]).includes(x))||
        t.red.failedRows&&JSON.stringify(t.red.failedRows)!==JSON.stringify(r.failedRows))
        issues.push(t.method+':red-mismatch');
    }else if(phase!=='mutation'&&r.failures) issues.push(t.method+':failure');
  }
  return issues;
}

// Observation only. Unknown files and shared configuration always broaden the recommendation.
export function impact(s){
  const paths=[...git('diff','--name-only','--no-renames','-z',s.baseSha).split('\0'),
    ...git('ls-files','--others','--exclude-standard','-z').split('\0')].filter(f=>f&&!f.startsWith('openspec/changes/'));
  const shared=path.join(git('rev-parse','--path-format=absolute','--git-common-dir').trim(),'pipeline-index-'+s.baseSha+'.json');
  let inherited={};
  try{
    const data=JSON.parse(fs.readFileSync(shared,'utf8'));
    if(data.base===s.baseSha&&data.checksum===hash(JSON.stringify(data.entries))&&data.linksHash===hash(JSON.stringify(data.links))) inherited=data.links;
  }catch{}
  const map={...inherited,...s.behaviors};
  const methods=new Set(),unknown=[];
  for(const f of paths){
    const matches=Object.values(map).filter(b=>b?.files?.includes(f)&&Array.isArray(b.tests));
    let changedSignature=false;
    if(matches.length&&f.endsWith('.java')){
      const signatures=src=>JSON.stringify(symbols(src).map(({name,types})=>[name,types]));
      try{
        changedSignature=!fs.lstatSync(f).isFile()||
          signatures(git('show',s.baseSha+':'+f))!==signatures(fs.readFileSync(f,'utf8'));
      }catch{changedSignature=true;}
    }
    if(changedSignature||!matches.length||!fs.existsSync(f)||/migration\/|(?:Base|Helper|Support)\.java$|Fixture|Config|\.xml$|\.ya?ml$/.test(f)) unknown.push(f);
    for(const b of matches) for(const t of b.tests) methods.add(t.method);
  }
  return {observationOnly:true,scope:unknown.length||!methods.size?'full':'targeted',unknown,methods:[...methods]};
}
