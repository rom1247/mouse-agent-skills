import test from 'node:test';
import assert from 'node:assert/strict';
import {select,coverage} from '../../skills/openspec-pipeline/scripts/behavior.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
const behavior=name=>({tasks:['1.1'],files:['src/App.java'],fixture:'mysql',risk:'ordinary',
  tests:[{method:'app.Test#'+name,rows:2,scenarios:['S1','S2'],red:{failures:1,exception:'AssertionError'}}]});
const state=()=>({batches:{one:['1.1']},behaviors:{one:behavior('a'),two:behavior('b')}});
test('two parameter rows with the right count but wrong failed row do not satisfy red',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'red-rows-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'TEST-app.Test.xml');
  const raw='<testsuite><testcase classname="app.Test" name="a[1]"/><testcase classname="app.Test" name="a[2]"><failure type="AssertionError">expected</failure></testcase></testsuite>';
  fs.writeFileSync(file,raw);
  const data={xml:[{file,hash:createHash('sha256').update(raw).digest('hex')}],collectMethods:true,exitCode:1,lastSummary:[2,1,0,0]};
  const {rows}=JSON.parse(execFileSync(process.platform==='win32'?'python':'python3',['-I','skills/openspec-pipeline/scripts/maven-diagnostic.py'],{input:JSON.stringify(data)}));
  const s=state(),red=s.behaviors.one.tests[0].red;
  red.failedRows=[2];
  const {tests}=select(s,'one','red');
  assert.deepEqual(coverage(tests,rows,'red'),[]);
  red.failedRows=[1];
  assert.deepEqual(coverage(tests,rows,'red'),['app.Test#a:red-mismatch']);
  red.failedRows=[3];
  assert.throws(()=>select(s,'one','red'),/invalid-red/);
});
test('combine compatible methods only',()=>{
  const s=state();
  assert.equal(select(s,'one,two','green').selector,'app.Test#a+b');
  for(const change of [{risk:'high'},{risk:'migration'},{fixture:'other'},{tasks:['2']},{files:['src/../app']}]) {
    assert.throws(()=>select({...s,behaviors:{...s.behaviors,two:{...behavior('b'),...change}}},'one,two','green'));
  }
  s.behaviors.one.risk='migration';
  assert.equal(select(s,'one','green').cold,true);
  delete s.behaviors.two.tests[0].red;
  assert.throws(()=>select(s,'two','red'));
});
test('require each planned row and red assertion, reject mixed failures',()=>{
  const {tests}=select(state(),'one,two','red');
  const row={total:2,failures:1,exceptions:['AssertionError']};
  const rows={'app.Test#a':row,'app.Test#b':row};
  assert.deepEqual(coverage(tests,rows,'red'),[]);
  assert.ok(coverage(tests,rows,'green').length);
  for(const delta of [{skipped:1},{errors:1},{total:1},{failures:0},{exceptions:['Different']}]){
    assert.ok(coverage(tests,{...rows,'app.Test#a':{...row,...delta}},'red').length);
  }
  assert.ok(coverage(tests,{...rows,extra:row},'red').length);
  assert.ok(coverage(tests,{}).length);
});
