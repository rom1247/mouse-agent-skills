import fs from 'node:fs';
import {refuse} from './workspace.mjs';
import {prepare} from './acceptance.mjs';
import {validateMap} from './behavior.mjs';
import {schedule} from './schedule.mjs';

const example={
  batches:{B1:['1.1']},
  criteria:{review:'spec review',items:[{id:'AC-DB-01',source:'S1',expected:'one row',kind:'test',group:'B1',tasks:['1.1'],files:['src/test/java/app/ApiIT.java']}]},
  behaviors:{create:{tasks:['1.1'],files:['src/test/java/app/ApiIT.java'],fixture:'mysql',risk:'ordinary',
    tests:[{method:'app.ApiIT#create',rows:2,scenarios:['S1'],red:{failures:2,exceptions:['java.lang.AssertionError','org.opentest4j.AssertionFailedError']}}]}},
  schedule:{B1:{shared:['ApiIT'],query:['ApiIT#create']}},
  ruling:{receipt:'maven-<uuid>.json',reason:'failure cause and evidence',retest:'maven-<uuid>.json'}
};
export function guidance(op,error){
  if(error==='missing-red-rows') return {field:'behaviors.*.tests[].red.failedRows',example:{failures:1,failedRows:[2],exception:'org.opentest4j.AssertionFailedError'}};
  if(error==='invalid-retest') return {field:'retest',hint:'Use a later passing receipt that covers the failed method.',example:example.ruling};
  if(error==='batch-map'||error==='invalid-batches') return {field:'batches',example:example.batches};
  if(error==='misplaced-build-option') return {field:'--intent/--expect',example:'maven-brief NAME --intent=red test -Dtest=ApiIT#create'};
  if(error==='split-reason-required') return {field:'reason',allowed:['capacity','module','retry','diagnosis','blocked']};
  if(error==='missing-red') return {field:'tests[].red',example:example.behaviors.create.tests[0]};
  if(!['setup','check-setup','criteria','schedule','behaviors','ruling'].includes(op)) return {};
  const field=error.includes('schedule')?'schedule':/behavior|test-map|red|unmapped/.test(error)?'behaviors':
    /criteri/.test(error)?'criteria':op;
  return {field,example:example[field]??{batches:example.batches,criteria:example.criteria,behaviors:example.behaviors,schedule:example.schedule}};
}

export function embedded(dir){
  const matches=[...fs.readFileSync(dir+'tasks.md','utf8').matchAll(/^~~~pipeline-json[ \t]*\r?\n([\s\S]*?)^~~~[ \t]*\r?$/gm)];
  if(matches.length!==1) refuse('expected-one-pipeline-json');
  try { return JSON.parse(matches[0][1]); } catch { refuse('invalid-setup-json'); }
}
export function draft(dir,tasks){
  if(!/^~~~pipeline-json\b/m.test(fs.readFileSync(dir+'tasks.md','utf8'))) return {};
  const input=embedded(dir);
  const keys=Object.keys(input?.batches??{});
  if(!keys.length||keys.some(k=>!/^B[1-9]\d*$/.test(k)||!Array.isArray(input.batches[k])||!input.batches[k].length))
    refuse('invalid-batches');
  const mapped=Object.values(input.batches).flat();
  const expected=tasks();
  if(mapped.length!==expected.size||new Set(mapped).size!==expected.size||mapped.some(t=>!expected.has(t))) refuse('batch-map');
  const state={batches:input.batches,completedBatches:[]};
  setup(state,dir,input);
  return state;
}
export function commands(s,tasks){
  return Object.entries(s.behaviors??{}).filter(([,b])=>b.tasks.every(t=>tasks.includes(t))).map(([id,b])=>({
    id,risk:b.risk,commands:(b.tests.some(t=>t.red)?['red','green']:['green']).map(phase=>
      ['verify-behavior',s.changeName,id,phase]),
    methods:b.tests.map(t=>({method:t.method,rows:t.rows,red:t.red}))
  }));
}
export function setup(s,dir,input){
  if(s.inFlight||s.deliveryCheckpoint||s.completedBatches?.length) refuse('frozen-map');
  if(!input?.criteria||!input?.behaviors||!input?.schedule) refuse('incomplete-setup');
  if(input.batches&&JSON.stringify(input.batches)!==JSON.stringify(s.batches)) refuse('batch-map');
  const map=validateMap(s,input.behaviors);
  for(const b of Object.values(map)){
    if(b.tests.some(t=>t.red&&t.red.failures<t.rows&&!t.red.failedRows)) refuse('missing-red-rows');
  }
  const covered=new Set(Object.values(map).flatMap(b=>b.tasks));
  if(Object.values(s.batches).flat().some(t=>!covered.has(t))) refuse('unmapped-task');
  const plans=schedule(s,input.schedule);
  const criteria=prepare(s,dir,input.criteria);
  s.behaviors=map;
  s.routing=input.schedule;
  return {criteria,plans,registered:Object.keys(map),withoutRed:Object.keys(map).filter(id=>!map[id].tests.some(t=>t.red))};
}
