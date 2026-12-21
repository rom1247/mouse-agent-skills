import test from 'node:test';
import assert from 'node:assert/strict';
import {commands,guidance} from '../../skills/openspec-pipeline/scripts/setup.mjs';
import {roleTotals} from '../../skills/openspec-pipeline/scripts/metrics.mjs';

test('instructions only cover the dispatched tasks and declared red phase',()=>{
  const behaviors=guidance('setup','incomplete-setup').example.behaviors;
  const s={changeName:'add-api',behaviors};
  assert.deepEqual(commands(s,[]),[]);
  assert.deepEqual(commands(s,['1.1'])[0].commands,[
    ['verify-behavior','add-api','create','red'],['verify-behavior','add-api','create','green']]);
  delete behaviors.create.tests[0].red;
  assert.equal(commands(s,['1.1'])[0].commands.length,1);
});
test('role aggregation retains peaks, excludes identifiers, subtracts cache',()=>{
  const roles=roleTotals([{role:'main',input:100,cache:75,requests:2,id:'private'},
    {role:'child',input:10,requests:1,peak:10},{role:'child',input:12,requests:3,peak:8}]);
  assert.equal(roles.main.uncached,25);
  assert.equal(roles.child.peak,10);
  assert.equal(roles.child.requests,4);
  assert.ok(!JSON.stringify(roles).includes('private'));
});
