import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { remoteSkillFileSystem } from '../src/adapters/remote-skills.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { TaskScheduler } from '../../../packages/task-scheduler/agent/index.mjs';
import { LogWatch, tailLocal } from '../../../packages/task-scheduler/agent/watch.mjs';

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(),'f-watch-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  return {directory,store:new TaskScheduler(directory)};
}
const spec = {title:'作业',file:'job.log',completed:'DONE',failed:'FAILED',everyMs:5000,until:new Date(20000).toISOString()};

test('lost access is not job failure, competing observers report a terminal event once',async t=>{
  const {store} = await fixture(t);
  const reports = [];
  let time = 0;
  const create = ()=>new LogWatch(store,async()=>{
    if (!time) throw Error('connection lost');
    return 'DONE\nFAILED\n';
  },job=>reports.push(job),()=>time);
  const watch = create();
  const task = await watch.subscribe(spec,'owner');
  assert.equal((await watch.subscribe(spec,'owner')).id,task.id);
  await watch.tick('owner');
  assert.equal((await watch.list('owner'))[0].reachable,false);
  assert.equal(reports.length,0);
  time = 5000;
  await Promise.all([watch.tick('owner'),create().tick('owner')]);
  time = 10000;
  await create().tick('owner');
  assert.deepEqual(reports.map(job=>job.status),['failed']);
});

test('cancellation, expiry and success in failures-only mode stay silent',async t=>{
  const {store} = await fixture(t);
  let time = 0, reads = 0;
  const watch = new LogWatch(store,async()=>{reads++;return 'FAILED\nDONE';},()=>assert.fail('unexpected notice'),()=>time);
  const job = await watch.subscribe(spec,'id');
  await assert.rejects(watch.cancel(job.id,'other'),/本会话/);
  await watch.cancel(job.id,'id');
  await watch.tick('id');
  await watch.subscribe(spec,'id');
  await watch.tick('id');
  await watch.subscribe(spec,'id');
  time = 20000;
  await watch.tick('id');
  assert.equal(reads,1);
  assert.deepEqual((await watch.list('id')).map(row=>row.status),['cancelled','completed','expired']);
});

test('local log observation stays in the project and reads only a bounded tail',async t=>{
  const {directory} = await fixture(t);
  const signal = new AbortController().signal;
  const remote = remoteSkillFileSystem({cwd:directory},async(command,stop)=>{
    assert.equal(stop,signal);
    return (await promisify(execFile)('/bin/sh',['-c',command],{signal:stop})).stdout;
  });
  const unusual = "run 'phase 1'.log";
  await writeFile(path.join(directory,unusual),'fixture');
  assert.equal(await remote.tailProjectLog(unusual,signal),'fixture');
  await writeFile(path.join(directory,'job.log'),'FAILED'+'x'.repeat(65536));
  assert.equal((await tailLocal(directory,'job.log',signal)).length,65536);
  await symlink(os.tmpdir(),path.join(directory,'outside'));
  await assert.rejects(tailLocal(directory,'outside',signal),/超出项目/);
  await assert.rejects(remote.tailProjectLog('../missing',signal));
});
