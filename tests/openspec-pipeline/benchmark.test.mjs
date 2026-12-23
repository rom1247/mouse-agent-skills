import test from 'node:test';
import assert from 'node:assert/strict';
import {benchmark} from '../../skills/openspec-pipeline/scripts/benchmark.mjs';

test('4.7 comparison retains blocked samples and excludes them from delivery timing',()=>{
  const rows=[];
  for(const project of ['Tag','JWT','Tablet','Signature']) for(const version of ['4.6','4.7'])
    for(const wallMs of [100,300,200]) rows.push({project,version,wallMs,source:'zcode-off-peak',
      scenario:'deliverable',outcome:'merged',sample:String(rows.length),base:'a',spec:'b',model:'c',scope:'d',
      environment:'e',requests:20,retries:1,uncached:90,queueMs:1,reviewMs:30,finalReviewMs:40,deliveryMs:50});
  assert.equal(benchmark(rows.slice(1)).coverageComplete,false);
  const blocked={...rows[0],sample:'other',wallMs:2,outcome:'blocked'};
  const result=benchmark([...rows,blocked]);
  assert.equal(result.coverageComplete,true);
  assert.equal(result.groups[0].delivered.wallMs.median,200);
  assert.equal(result.groups[0].all.wallMs.min,2);
  assert.throws(()=>benchmark([...rows,rows[0]]),/duplicate/);
  assert.throws(()=>benchmark([...rows,{...blocked,base:'x'}]),/incomparable/);
});
