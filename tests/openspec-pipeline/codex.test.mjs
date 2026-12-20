import test from 'node:test';
import assert from 'node:assert/strict';
import {decoder,successful,usage} from '../../skills/openspec-pipeline/scripts/executor.mjs';

const executor={kind:'codex'};
const start={type:'turn.started'};
const message=text=>({type:'item.completed',item:{type:'agent_message',text}});
const end={type:'turn.completed',usage:{input_tokens:4}};
function read(...events) {
  const output=decoder(executor);
  const data=events.map(event=>JSON.stringify(event)).join('\r\n');
  for(let i=0;i<data.length;i+=13) assert.ok(output.push(data.slice(i,i+13)));
  return output.finish();
}

test('Codex uses only the last completed message in a single complete turn',()=>{
  const value=read(start,message('working'),message('EDITED'),end);
  assert.equal(value.result.response,'EDITED');
  assert.ok(successful(executor,value.result));
  for(const events of [[start,end],[start,message('EDITED')],[message('EDITED'),end],
    [start,message('BLOCKED by policy'),end],[start,message('EDITED'),end,end],
    [start,message('EDITED'),start,end],[{type:'result',success:true}]]) {
    assert.equal(successful(executor,read(...events).result),false);
  }
});

test('Codex accepts startup metadata warnings and records reported cache writes',()=>{
  const warning={type:'item.completed',item:{type:'error',severity:'warning',message:'Model metadata not found'}};
  const value=read(warning,start,message('EDITED'),{...end,usage:{cache_write_input_tokens:0}});
  assert.equal(value.failure,undefined);
  assert.ok(successful(executor,value.result));
  assert.equal(usage('codex',value.result.usage).cacheWrite,0);
  assert.equal(usage('codex',{}).cacheWrite,null);
});

test('Codex terminal failures override earlier messages and later success',()=>{
  for(const [event,reason] of [
    [{type:'turn.failed',error:{message:'permission denied'}},'permission'],
    [{type:'error',message:'cancelled'},'cancelled'],
    [{type:'turn.failed',error:{message:'HTTP 429'}},'rate-limit'],
    [{type:'error',message:'unknown'},'worker-failed'],
    [{type:'item.completed',item:{type:'error',message:'permission denied'}},'permission'],
    [{type:'item.completed',item:{type:'file_change',status:'failed'}},'worker-failed']
  ]) assert.equal(read(start,message('EDITED'),event,end).failure,reason);
});
