import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';
import { explore } from '../../../packages/side-agent/agent/explore.mjs';

const directions = ['成本','可靠性','性能','兼容性'].map(label=>({label,question:'怎样衡量'+label}));
const answer = label=>({stopReason:'completed',structured:{finding:label,evidence:['a:4'],uncertainty:'unknown',next:'verify'}});

test('the real child manager isolates explorers and validates retried structured output', async t=>{
  const fixture = await setup();
  t.after(()=>fixture.cleanup());
  const manager = fixture.ctx.subagents;
  const parent = fixture.parent('exploration');
  manager.options.sharedCapabilities = ()=>['versions'];
  manager.options.sharedPlugins = ()=>[{id:'live'}];
  const report = await explore(manager,parent,directions.slice(0,2));
  assert.equal(report.completed,2);
  assert.equal(report.results[0].finding,'isolated');
  assert.equal(fixture.delivered.length,0);
  assert.equal(manager.active.size,0);
  const entries = await manager.listChildren(parent);
  assert.ok(entries.every(row=>row.group===report.group && row.outcome==='completed' && row.finishedAt));
});

test('independent directions run two at a time, preserve order and retain partial evidence',async()=>{
  let running = 0, peak = 0;
  const groups = new Set(), updates = [];
  const manager = {async startActivation({label,request,delivery}) {
    assert.equal(request.maxDepth,1);
    assert.equal(delivery,'caller');
    groups.add(request.exploration);
    request.started(label);
    peak = Math.max(peak,++running);
    return {result:new Promise(resolve=>setImmediate(()=>{
      running--;
      resolve(label==='可靠性' ? {stopReason:'error'} : answer(label));
    }))};
  }};
  const report = await explore(manager,{},directions,undefined,rows=>updates.push(rows));
  assert.equal(peak,2);
  assert.deepEqual([...groups],[report.group]);
  assert.equal(report.completed,3);
  assert.deepEqual(report.results.map(r=>r.label),directions.map(d=>d.label));
  assert.deepEqual(report.results[2].evidence,['a:4']);
  assert.equal(updates[0][3].state,'queued');
  assert.equal(updates.at(-1)[1].state,'error');
  assert.deepEqual(updates.at(-1)[2].evidence,['a:4']);
  assert.ok(updates.at(-1)[2].elapsedMs>=0);
});

test('stopping a group aborts both active members and never starts waiting work',async()=>{
  const controller = new AbortController();
  let started = 0;
  const manager = {async startActivation({signal}) {
    started++;
    const result = new Promise(resolve=>signal.addEventListener('abort',()=>resolve({stopReason:'aborted'})));
    if (started === 2) controller.abort();
    return {result};
  }};
  const report = await explore(manager,{},directions,controller.signal);
  assert.equal(started,2);
  assert.ok(report.results.every(row=>row.state==='aborted'));
  await assert.rejects(explore(manager,{},[directions[0],directions[0]]),/重复/);
  await assert.rejects(explore(manager,{},directions.slice(0,1)),/2 至 6/);
  assert.equal(started,2);
});
