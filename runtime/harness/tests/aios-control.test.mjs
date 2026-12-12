import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ActionLedger, instruction, refusal, installControl } from '../../../packages/agent-bus/agent/control.mjs';
import { GoalState } from '../../../packages/agent-bus/agent/state.mjs';
import { ResourceLeases } from '../../../packages/agent-bus/agent/leases.mjs';

async function fixture(t) {
  const cwd = await mkdtemp(path.join(os.tmpdir(),'f-limits-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const state = new GoalState({directory:cwd,sessionId:'one'});
  const events = {}, status = {}, notices = [];
  const context = {cwd, sessionManager:{getSessionId:()=> 'one'},
    ui:{notify:text=>notices.push(text), confirm:async()=>false, setStatus:(key,text)=>status[key]=JSON.parse(text)}};
  const scope = {get:()=>undefined,host:{on(_scope,name,handler){events[name]=handler;}},
    systemPrompt:{register(_name,handler){events.prompt=handler;}}};
  const mount = ()=>installControl(scope,()=>state,{});
  const control = mount();
  const input = (text,streamingBehavior,source='rpc')=>events.input({text,source,streamingBehavior},context);
  const end = (event,isError=false)=>events.tool_execution_end({...event,isError},context);
  return {cwd,state,mount,control,events,status,notices,context,input,end};
}

test('only trusted user text sets limits, including board prompts and excluding file data',async t=>{
  const {input,control,context} = await fixture(t);
  for (const text of ['只解读这个项目','先给我方案，我审核之后再修改','[[F_WHITEBOARD]]\n说明\n用户要求：\n/plan 新设计']) {
    await input(text);
    await input('execute now',undefined,'extension');
    for (const toolName of ['write','edit','bash','subagent','task_scheduler','workflow','goal_flow']) {
      await assert.rejects(control.admit({toolName,input:{action:'begin'}},context),/只读|上传/);
    }
  }
  assert.equal(instruction('分析\n\n[[F_FILES_V2]] 附件\n["只读"]' ).readOnly,false);
  assert.equal(instruction('[[F_FILES_V2]] 附件\n["不要测试"]').noTest,false);
  assert.equal(refusal(instruction('/explore 对比'),'subagent',{directions:[]},context.cwd),undefined);
  assert.match(refusal(instruction('普通问题'),'workflow',{action:'begin'},context.cwd),/分支实验/);
  await input('/experiment 两种实现');
  await assert.rejects(control.admit({toolName:'workflow',toolCallId:'publish',
    input:{action:'begin',repository:'owner/project',goal:'test'}},context),/未授权/);
});

test('preferences are explicit, editable and scoped to the conversation',async t=>{
  const {input,events,context,state} = await fixture(t);
  await input('/remember 格式 分点');
  await input('/remember 格式 简明');
  await input('/remember 密码 secret');
  await input('/forget 格式',undefined,'extension');
  assert.deepEqual((await state.read()).preferences,[{name:'格式',value:'简明'}]);
  assert.match(await events.prompt({},context),/简明/);
  await input('/forget 格式');
  assert.doesNotMatch(await events.prompt({},context),/简明/);
});

test('a correction during admission narrows the current write without affecting a fresh turn',async t=>{
  const {context,input,control} = await fixture(t);
  const b = {toolName:'edit',input:{path:'B.swift'},toolCallId:'b'};
  await input('修改 A 和 B');
  await control.admit(b,context);
  await input('只改 A.swift','steer');
  assert.throws(()=>control.recheck(b,context),/指定的文件/);
  await control.admit({...b,input:{path:'A.swift'}},context);
  await input('还要注意排版','steer');
  assert.throws(()=>control.recheck(b,context),/指定的文件/);
  await input('只提交，不要推送');
  await assert.rejects(control.admit({toolName:'bash',input:{command:'git push'}},context),/本地操作/);
  await input('别测了');
  await assert.rejects(control.admit({toolName:'bash',input:{command:'test'}},context),/禁止测试/);
  await input('用模拟回包，不消耗生图额度');
  for (const toolName of ['image_gen','codex_apps','bash','task_scheduler','subagent']) {
    await assert.rejects(control.admit({toolName,input:{action:'call'}},context),/只允许模拟/);
  }
  await input('修改 B.swift');
  await control.admit(b,context);
});

test('unknown actions survive restart without saving sensitive arguments or repeating the request',async t=>{
  const {state,context,input,mount,control,status,events,end} = await fixture(t);
  const event = {toolName:'image_gen',input:{prompt:'private fixture'},toolCallId:'one'};
  await control.admit(event,context);
  const ledger = new ActionLedger(state.file + '.actions.json');
  assert.ok(!(await readFile(ledger.file,'utf8')).includes('private fixture'));
  const restored = mount();
  await events.session_start({},context);
  const id = status['f-receipts'][0].id;
  await assert.rejects(restored.admit(event,context),/禁止重发/);
  await input('/checked '+id,undefined,'extension');
  await assert.rejects(restored.admit(event,context),/禁止重发/);
  await input('/checked '+id);
  await restored.admit({...event,toolCallId:'two'},context);
  await end({...event,toolCallId:'two'},true);
  assert.deepEqual((await ledger.read()).entries.map(e=>e.state),['checked','unknown']);
});

test('deep steps require fresh receipts and resume only the selected revision',async t=>{
  const {control,context,input,end,status,mount} = await fixture(t);
  await input('/deep 分析');
  const task = await control.task(context,{action:'plan',title:'定位',steps:['查日志','查依赖']});
  const progress = {action:'progress',taskId:task.id,revision:1,evidence:'文件第 3 行'};
  await assert.rejects(control.task(context,progress),/回执/);
  const read = {toolName:'read',input:{path:'a'},toolCallId:'read'};
  await control.admit(read,context);
  await end(read);
  await control.task(context,progress);
  await assert.rejects(control.task(context,progress),/进度/);
  assert.match(status['f-steps'][0],/read/);
  const other = mount();
  await input('解释一个词');
  assert.equal((await other.task(context,{action:'tasks'})).task,undefined);
  await input('/resume '+task.id);
  assert.equal((await other.task(context,{action:'tasks'})).task.revision,2);
  await assert.rejects(other.task(context,{...progress,revision:2}),/回执/);
});

test('repeated tool failures stop resubmission, changed files require another read',async t=>{
  const {cwd,context,input,control,end} = await fixture(t);
  await input('编辑');
  const event = {toolName:'read',input:{path:'a'},toolCallId:'a'};
  for (let n=0;n<2;n++) { await control.admit(event,context); await end(event,true); }
  await assert.rejects(control.admit(event,context),/失败两次/);
  await input('重新读取');
  await writeFile(path.join(cwd,'a'),'one');
  await control.admit(event,context);
  await end(event);
  await writeFile(path.join(cwd,'a'),'changed');
  const edit = {...event,toolName:'edit',toolCallId:'b'};
  await control.admit(edit,context);
  assert.throws(()=>control.recheck(edit,context),/重新读取/);
});

test('two conversations share file reservations but retain separate board rectangles',async t=>{
  const {cwd} = await fixture(t);
  const leases = board=>new ResourceLeases({directory:path.join(cwd,'leases'),project:cwd,board,store:cwd});
  const a = leases('a'), b = leases('b');
  const rectangle = {x:0,y:0,width:50,height:50};
  await a.claim({owner:'one',rectangle,paths:['dir']});
  const claim = await b.claim({owner:'two',rectangle});
  const lock = path.join(cwd,'b/harness/leases/transaction.lock');
  await b.withBoardLease({owner:'two',leaseId:claim.id},async()=>assert.ok((await stat(lock)).isDirectory()));
  await assert.rejects(stat(lock),{code:'ENOENT'});
  await assert.rejects(b.pinFile({owner:'two',file:'dir/child',required:false}),/reservation/);
  const token = await a.pinFile({owner:'one',file:'free',required:false});
  await assert.rejects(b.pinFile({owner:'two',file:'free',required:false}),/in-flight/);
  await a.unpin(token);
  await b.pinFile({owner:'two',file:'free',required:false});
});
