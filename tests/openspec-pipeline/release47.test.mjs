import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {compare} from '../../skills/openspec-pipeline/scripts/baseline.mjs';
import {hash} from '../../skills/openspec-pipeline/scripts/workspace.mjs';
import {testClasses,resolveMethods,evidenceMethod} from '../../skills/openspec-pipeline/scripts/methods.mjs';
import {coverage} from '../../skills/openspec-pipeline/scripts/behavior.mjs';
import {environmentRisks} from '../../skills/openspec-pipeline/scripts/diagnostics.mjs';

function repo(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'p47-tests-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(os.tmpdir()));
    assert.match(path.basename(root),/^p47-tests-\w+/);
    fs.rmSync(root,{force:true,recursive:true});
  });
  execFileSync('git',['init','-q'],{cwd:root});
  return {root,write(f,v){
    fs.mkdirSync(path.dirname(path.join(root,f)),{recursive:true});
    fs.writeFileSync(path.join(root,f),v);
  }};
}
test('Signature short names use all test sources including untracked modules',t=>{
  const {root,write}=repo(t);
  write('src/test/java/p/ApiTests.java','package p; class ApiTests {}');
  const tests=Array.from({length:31},(_,i)=>({method:'ApiTests#m'+i,rows:1}));
  const canonical=resolveMethods(tests,testClasses(root));
  assert.equal(canonical[0].method,'p.ApiTests#m0');
  const rows=Object.fromEntries(canonical.map(x=>[x.method,{total:1}]));
  assert.deepEqual(coverage(canonical,rows),[]);
  delete rows['p.ApiTests#m1'];
  assert.deepEqual(coverage(canonical,rows),['p.ApiTests#m1:coverage']);
  assert.ok(evidenceMethod(root,'ApiTests#m0',Object.keys(rows)));
  write('mod/src/test/java/q/ApiTests.java','package q; class ApiTests {}');
  assert.throws(()=>resolveMethods(tests,testClasses(root)),/ambiguous-test-class/);
  assert.ok(!evidenceMethod(root,'ApiTests#m0',Object.keys(rows)));
  assert.equal(resolveMethods([{method:'p.ApiTests#m0'}],testClasses(root))[0].method,'p.ApiTests#m0');
  assert.throws(()=>resolveMethods([{method:'Unknown#m'}],testClasses(root)),/missing-test-class/);
});
test('red allows explicit alternatives but not arbitrary exceptions or row drift',()=>{
  const test={method:'a.C#m',rows:2,red:{failures:1,failedRows:[1],exceptions:['java.lang.AssertionError','org.opentest4j.AssertionFailedError']}};
  const row={total:2,failures:1,failedRows:[1],exceptions:['java.lang.AssertionError']};
  const check=delta=>coverage([test],{'a.C#m':{...row,...delta}},'red');
  assert.deepEqual(check({}),[]);
  assert.ok(check({failedRows:[2]}).length);
  assert.ok(check({exceptions:['IllegalStateException']}).length);
});
test('Tablet rejects shared test middleware without connecting or leaking values',t=>{
  const {root,write}=repo(t);
  write('pom.xml','<project/>');
  write('src/test/resources/application-test.yml','rabbitmq:\n  host: 192.168.10.1\n');
  assert.deepEqual(environmentRisks(root),[{code:'shared-service',path:'src/test/resources/application-test.yml',line:2}]);
  write('src/test/resources/application-test.yml','rabbitmq:\n  host: localhost\n');
  assert.deepEqual(environmentRisks(root),[]);
});
const ok=['p.Api#ok','ok','pass',''],fail=['p.Old#fails','a','failure','reason'],skip=['p.Old#skip','b','skipped',''];
function receipt(list){
  const count=k=>list.filter(x=>x[2]===k).length;
  const failures=count('failure'),errors=count('error');
  return {base:'base',commandDigest:'cmd',toolchain:'same',environment:{mode:'cold'},argsHash:hash('["test"]'),
    xml:[{}],full:true,unchanged:true,cases:list,lastSummary:[list.length,failures,errors,count('skipped')],
    diagnostic:{source:'xml',outcome:errors?'test-error':'assertion-failure'},exitCode:Number(Boolean(failures+errors))};
}
test('JWT accepts same failure with new green test, rejects substitutions and missing tests',()=>{
  const before=receipt([fail,ok]),added=['p.Api#new','new','pass',''];
  assert.equal(compare(before,receipt([fail,ok,added]),new Set(['p.Api#new'])).green,2);
  for(const list of [[ok],[ok,fail,fail],[ok,['p.Other#fails','x','failure','reason']],
    [ok,[fail[0],'a','failure','changed']],[ok,[fail[0],'a','error','reason']],[ok,fail,skip]])
    assert.throws(()=>compare(before,receipt(list),new Set()));
  assert.throws(()=>compare(before,before,new Set(['p.Old#fails'])),/required-test/);
  assert.throws(()=>compare(before,{...before,toolchain:'new'},new Set()),/incomparable/);
});
test('Signature permits only evidenced unrelated static skip, keeps original counts',()=>{
  const r=receipt([ok,skip]),proof=new Set(['p.Old#skip']);
  assert.throws(()=>compare(r,r,new Set()),/unknown-skip/);
  assert.deepEqual(compare(r,r,new Set(),proof).skipped,['b']);
  assert.deepEqual(r.lastSummary,[2,0,0,1]);
  assert.throws(()=>compare(r,r,new Set(['p.Old']),proof),/required-test/);
  assert.throws(()=>compare(r,{...r,lastSummary:[2,0,0,0]},new Set(),proof),/incomplete/);
});
