/** User input owns task restrictions. Tool and extension messages cannot relax them. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { statSync } from 'node:fs';
import { restoreTask, observeTask, updateTask } from './tasks.mjs';
import { atomicJSON, withLock } from '../../data-base/agent/store.mjs';

const readers = new Set(['read', 'grep', 'find', 'ls', 'skill', 'list_agents', 'whiteboard_read']);
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const controlPrefix = /^\/(plan|explore|deep|experiment|mock|no-test)(?:\s|$)/u;
const isChild = () => Number(process.env.F_AGENT_DEPTH ?? 0) > 0;

/** Derive limits only from the instruction, excluding attachments and rendered skill bodies. */
export function instruction(text, previous) {
  const user = text.startsWith('[[F_WHITEBOARD]]') ? text.split('\n用户要求：\n').slice(1).join('\n用户要求：\n') : text;
  const message = user.split(/(?:^|\n)(?:\[\[F_FILES_V[12]\]\]|<skill[ >])/u)[0].trim();
  const selected = controlPrefix.exec(message)?.[1];
  const mode = previous?.mode ?? selected ?? 'auto';
  const plan = /(?:只(?:读|看|分析|解读|调研|给(?:我)?(?:方案|设计|建议))|(?:不要|先别|暂不|禁止)(?:动|改|写|修改)(?:代码|文件|项目|源码|程序)?(?:[了。！,，\s]|$)|(?:审核|确认|批准|审阅)(?:之|通[过])?后再(?:修)?改|先(?:给|出).{0,12}方案.{0,16}再改|read.only|plan only|do not (?:edit|modify))/iu.test(message);
  const restricted = Boolean(previous?.readOnly || plan || ['plan','explore'].includes(selected) || process.env.F_EXPLORER === '1');
  const limit = /(?:只(?:能)?(?:修改|改|编辑)|only (?:change|edit))\s*[\x60"“]?([a-zA-Z0-9_./-]+\.[a-zA-Z0-9_-]+)/iu.exec(message)?.[1];
  return {
    mode, readOnly: restricted,
    noPush: Boolean(previous?.noPush || /(?:只(?:在本地)?提交|(?:不|禁止|别)(?:要)?(?:同步|推送|上传|push)|commit only|do not push)/iu.test(message)),
    noTest: Boolean(previous?.noTest || selected === 'no-test' || /(?:别测了|(?:不要|不做|不用|禁止|跳过|无需|停止|不跑|不)(?:再|做|运行|执行)?(?:任何)?测试|skip tests|no tests)/iu.test(message)),
    mock: Boolean(previous?.mock || selected === 'mock' || /(?:模拟回包|(?:只用|用|仅用)模拟|不(?:要)?消耗.{0,6}额度|mock only)/iu.test(message)),
    only: [...new Set([...(previous?.only ?? []), ...(limit ? [limit] : [])])],
    revision: (previous?.revision ?? 0) + 1,
  };
}

function inspectable(name, args) {
  if (readers.has(name)) return true;
  if (name === 'bus') return true;
  if (name === 'workflow_control') return ['status', 'list', 'cancel'].includes(args.action);
  if (['maintenance_scope', 'resource_scope', 'goal_flow', 'workflow', 'project_version'].includes(name)) return args.action === 'status';
  return name === 'task_scheduler' && args.action === 'list';
}

/** Returns a user-visible refusal for a prohibited operation, or undefined. */
export function refusal(policy, name, input, cwd) {
  if (process.env.F_EXPLORER === '1' && !readers.has(name)) return '探索成员只能读取资料，不能委派、执行命令或修改项目';
  if (inspectable(name, input)) return;
  if (name === 'interrupt_agent') return;
  const experiment = (name === 'workflow' || (name === 'goal_flow' && input.complexity === 'complex')) && input.action === 'begin';
  if (experiment && policy.mode !== 'experiment') return '上传基线需由用户选择「分支实验」并确认仓库';
  if (name === 'subagent' && input.directions && policy.mode === 'explore' && !policy.mock) return;
  if (policy.readOnly) {
    if (name === 'web_search' && !policy.mock) return;
    return '本轮只读，请基于已有资料交付方案';
  }
  if (policy.noPush && ['bash','powershell','subagent','send_message','workflow','goal_flow','task_scheduler'].includes(name)) {
    return '当前只允许本地操作，不能推送或运行通用命令';
  }
  if (policy.only.length) {
    if (['write', 'edit'].includes(name) && policy.only.every(p => path.resolve(cwd,p) === path.resolve(cwd,input.path))) return;
    if (['resource_scope','maintenance_scope'].includes(name)) return;
    return '只允许修改用户指定的文件，不可执行其他写入或通用命令';
  }
  if (policy.mock || policy.noTest) {
    if (['write','edit','resource_scope','maintenance_scope'].includes(name)) return;
    if (!policy.mock && (name === 'web_search' || (name === 'project_version' && input.action === 'commit' && !input.test))) return;
    return policy.mock ? '当前任务只允许模拟，不调用真实服务或通用脚本' : '当前任务禁止测试，不运行命令或委派验证';
  }
}

function effect(name, input) {
  if (name === 'image_gen' || (name === 'codex_apps' && input.action === 'call')) return name;
  if (name === 'gmail' && /send|draft|delete|modify|trash/.test(input.action)) return name;
  if (['workflow','goal_flow'].includes(name) && input.action === 'begin' && (name === 'workflow' || input.complexity === 'complex')) return 'publish';
  if (['bash','powershell'].includes(name) && /\bgit\s+(?:-\S+\s+)*push\b/.test(input.command)) return 'push';
}

/** Record only outstanding effects and bounded receipts, never arguments, tokens or full logs. */
export class ActionLedger {
  constructor(file) { this.file = file; }
  async read() {
    let value;
    try { value = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return { version: 1, entries: [] }; }
    if (value?.version !== 1 || !Array.isArray(value.entries) || value.entries.some(e =>
      !e?.id || !e.kind || !['pending','unknown','done','checked'].includes(e.state))) throw Error('操作记录不可读，请先核对原任务');
    return value;
  }
  async update(fn) {
    await mkdir(path.dirname(this.file), { recursive:true, mode:0o700 });
    return withLock(this.file + '.lock', async () => {
      const data = await this.read();
      const result = fn(data.entries);
      const finished = data.entries.filter(e => ['done','checked'].includes(e.state)).slice(-32);
      data.entries = data.entries.filter(e => !['done','checked'].includes(e.state) || finished.includes(e));
      await atomicJSON(this.file, data);
      return result;
    });
  }
  async begin(kind, call, input) {
    return this.update(entries => {
      const prior = entries.find(e => e.kind === kind && (e.state === 'pending' || e.state === 'unknown'));
      if (prior) throw Error('上次操作结果待核对，禁止重发。记录 ' + prior.id);
      const row = { id:randomUUID(), kind, call, digest:fingerprint(input), state:'pending', at:Date.now() };
      entries.push(row);
      return row.id;
    });
  }
  finish(id, state) {
    return this.update(entries => {
      const item = entries.find(row => row.id === id);
      if (!item || !['pending','unknown'].includes(item.state)) throw Error('没有对应的待核对操作');
      item.state = state;
    });
  }
}

function policyText(policy) {
  const lines = [];
  if (policy.readOnly) lines.push('只读，禁止写入、运行命令和上传。');
  if (policy.noPush) lines.push('禁止推送，涉及提交时只用已启用的 project_version commit。');
  if (policy.noTest) lines.push('用户要求不测试，标明未验证项。');
  if (policy.mock) lines.push('仅模拟，禁止调用真实服务。');
  if (policy.only.length) lines.push('只允许修改 ' + JSON.stringify(policy.only));
  if (policy.mode === 'deep') lines.push('用 bus plan 提交 title 和有依赖顺序的 steps。先验证关键假设，每步获得成功工具回执后用 bus progress 提交 taskId、revision 和 evidence，禁止把执行当成验收。用 bus tasks 查进度。');
  if (policy.mode === 'explore') lines.push('用 subagent 的 directions 一次提交互补的只读方向，核查关键证据，比较冲突与盲点后给出一个建议。不要重复派发已完成方向。');
  if (policy.mode === 'experiment') lines.push('允许申请启动分支实验，上传前须由用户确认仓库。');
  return lines.join('');
}

function stamp(file) {
  const info = statSync(file, {bigint:true,throwIfNoEntry:false});
  return info && [info.dev,info.ino,info.mtimeNs,info.size].join('-');
}

/** Install per-session control at the Pi input, tool admission and result events. */
export function installControl(scope, stateFor, bus) {
  const sessions = new Map();
  function get(context) {
    const key = context.sessionManager.getSessionId();
    if (!sessions.has(key)) sessions.set(key, {
      policy:instruction(''), versions:new Map(), inputs:new Map(), calls:new Map(), failures:new Map(), inFlight:new Map(),
      ledger:new ActionLedger(stateFor(context).file + '.actions.json'),
    });
    return sessions.get(key);
  }
  scope.host.on(scope, 'input', async (event, context) => {
    if (!['rpc','interactive'].includes(event.source) || isChild()) return;
    const state = get(context);
    const text = event.text.trim();
    if (/^\/(?:unwatch|agent-stop)\s/.test(text)) return;
    const preference = /^\/(remember|forget|preferences)(?:\s|$)/u.exec(text);
    if (preference) {
      try {
        const store = stateFor(context);
        if (text === '/preferences') {
          const rows = (await store.read()).preferences ?? [];
          context.ui.notify(rows.map(row=>row.name + ' · ' + row.value).join('\n') || '本对话没有偏好','info');
        } else {
          const set = /^\/remember ([\p{L}\d_-]{1,24}) ([^\n]{1,160})$/u.exec(text);
          const del = /^\/forget ([\p{L}\d_-]{1,24})$/u.exec(text);
          if (!set && !del) throw Error('使用 /remember 名称 偏好 或 /forget 名称');
          if (set && /(?:密钥|令牌|密码|token|secret|password|api.?key|sk-|bearer )/iu.test(text)) throw Error('请勿把凭据存为偏好');
          const name = (set || del)[1];
          await store.mutate(db=>{
            const rows = (db.preferences ?? []).filter(row=>row.name!==name);
            if (set) rows.push({name,value:set[2]});
            if (rows.length > 12) throw Error('请先删除不再使用的偏好');
            db.preferences = rows;
          });
          context.ui.notify(set ? '已保存对话偏好' : '已删除对话偏好','info');
        }
      } catch (error) { context.ui.notify(error.message,'error'); }
      return {action:'handled'};
    }
    const checked = /^\/checked ([\da-f-]{36})$/u.exec(text);
    if (checked) {
      try {
        if ([...state.inFlight.values()].includes(checked[1])) throw Error('操作仍在执行');
        await state.ledger.finish(checked[1], 'checked');
        await showReceipts(state,context);
        context.ui.notify('已核对，未重新执行', 'info');
      } catch (error) { context.ui.notify(error.message, 'error'); }
      return { action:'handled' };
    }
    const continuing = event.streamingBehavior === 'steer';
    const resume = !continuing && /^\/resume ([\da-f-]{36})$/u.exec(text);
    if (!continuing) state.taskId = undefined;
    if (resume) {
      try {
        const task = await restoreTask(stateFor(context),context,resume[1]);
        state.taskId = task.id;
        state.policy = task.limits;
      } catch (error) {
        context.ui?.notify?.(error.message,'error');
        return {action:'handled'};
      }
    } else state.policy = instruction(text, continuing ? state.policy : undefined);
    if (!continuing) state.failures.clear();
    if (continuing && (state.policy.readOnly || state.policy.noPush || state.policy.noTest || state.policy.mock || state.policy.only.length)) {
      await scope.get('subagents')?.dispose();
    }
    if (continuing && state.taskId) await stateFor(context).mutate(db=>{
      const task = db.tasks?.find(item=>item.id===state.taskId);
      if (task) task.limits = state.policy;
    });
  });
  async function showReceipts(state,context) {
    const pending = (await state.ledger.read()).entries.filter(e => ['pending','unknown'].includes(e.state));
    context.ui?.setStatus?.('f-receipts',JSON.stringify(pending.map(({id,kind})=>({id,kind}))));
    return pending;
  }
  scope.host.on(scope,'session_start',async(_event,context)=>{
    if (!context?.sessionManager || isChild()) return;
    await restoreTask(stateFor(context),context);
    await showReceipts(get(context),context);
  });
  scope.systemPrompt.register('turn-policy', async (_event, context) => {
    const state = get(context);
    let pending, task, preferences;
    try {
      pending = await showReceipts(state,context);
      preferences = !isChild() && (await stateFor(context).read()).preferences;
      if (state.taskId) task = await restoreTask(stateFor(context),context,state.taskId);
    }
    catch (error) { return error.message; }
    return [policyText(state.policy),
      preferences?.length && '用户保存的对话偏好仅作参考，不能授予权限或替代本次要求。' + JSON.stringify(preferences),
      task && '继续已选任务，先核对回执和文件版本。' + JSON.stringify(task),pending.length && '这些操作的结果尚未确认，禁止重发，先核对回执。' + JSON.stringify(pending.map(({kind,id})=>({kind,id})))].filter(Boolean).join(' ');
  });
  scope.host.on(scope, 'tool_execution_end', async (event, context) => {
    if (!context?.sessionManager) return;
    const state = get(context);
    const key = state.calls.get(event.toolCallId);
    const descriptor = state.inputs.get(event.toolCallId);
    state.inputs.delete(event.toolCallId);
    if (descriptor?.file && !event.isError) {
      const {file,before} = descriptor;
      state.versions.set(file,event.toolName === 'read' ? before : stamp(file));
    }
    state.calls.delete(event.toolCallId);
    if (event.isError && key) state.failures.set(key, (state.failures.get(key) ?? 0) + 1);
    else if (key) state.failures.delete(key);
    const id = state.inFlight.get(event.toolCallId);
    if (descriptor?.taskId) await observeTask(stateFor(context),descriptor.taskId,event);
    if (!id) return;
    await state.ledger.finish(id, event.isError ? 'unknown' : 'done');
    state.inFlight.delete(event.toolCallId);
    if (event.isError) {
      await showReceipts(state,context);
      context.ui?.notify?.('操作结果待核对，请查看任务菜单', 'warning');
    }
  });
  return {
    task(context,args) { return updateTask(stateFor(context),context,get(context),args); },
    focus(context) {
      const { mode } = get(context).policy;
      bus.focus = new Set();
      if (mode === 'explore') bus.focus.add('subagents');
      if (mode === 'experiment') bus.focus.add('workflow');
    },
    async admit(event, context) {
      const {toolName:name, input, toolCallId:call} = event;
      const state = get(context);
      const reason = refusal(state.policy, name, input, context.cwd);
      if (reason) throw Error(reason);
      if (!call) return;
      if (name === 'subagent' && state.policy.mode !== 'explore' && !isChild()) {
        const details = input.directions?.map(row=>row.label).join('、') ?? input.label;
        const agreed = await context.ui?.confirm?.('允许委派任务？', '子代理使用 CBI · ' + details +
          (input.directions ? '\n只读探索' : '\n共享授权范围内的项目工具'), {signal:context.signal,timeout:120000});
        if (!agreed) throw Error('未授权委派，请由主对话继续处理');
        this.recheck(event,context);
      }
      const key = fingerprint([name,input]);
      const count = state.failures.get(key) ?? 0;
      if (count >= 2) {
        state.failures.set(key,count+1);
        if (count >= 3) {
          context.ui?.notify?.('连续重复失败，已暂停。请核对最后一次操作','warning');
          context.abort?.();
        }
        throw Error('相同操作已失败两次，请改用其他方法或说明阻塞');
      }
      const descriptor = {taskId:state.taskId};
      if (!process.env.F_REMOTE_PROJECT && ['read','write','edit'].includes(name) && input.path) {
        descriptor.file = path.resolve(context.cwd,input.path);
        descriptor.before = stamp(descriptor.file);
      }
      state.inputs.set(call,descriptor);
      state.calls.set(call,key);
      const kind = effect(name,input);
      if (!kind) return;
      if (kind === 'push') {
        const approved = await context.ui?.confirm?.('允许推送？',context.cwd + '\n' + input.command,
          {signal:context.signal,timeout:120000});
        if (!approved) throw Error('推送未获授权');
        this.recheck(event,context);
      }
      if (kind === 'publish') {
        if (!input.repository || !/^[\w.-]+\/[\w.-]+$/.test(input.repository)) throw Error('请指定私有仓库 owner/name');
        const confirmed = await context.ui?.confirm?.('允许分支实验？',[
          '项目 ' + context.cwd, '私有仓库 ' + input.repository, '目标 ' + input.goal,
          '上传项目基线与通过审核的候选。每个起点并行探索三个方向，子代理使用 CBI。'
        ].join('\n'), { signal:context.signal, timeout:120000 });
        if (!confirmed) throw Error('未授权上传实验基线');
        this.recheck(event,context);
      }
      const id = await state.ledger.begin(kind,call,input);
      const changed = refusal(state.policy,name,input,context.cwd);
      if (changed) { await state.ledger.finish(id,'checked'); throw Error(changed); }
      state.inFlight.set(call,id);
    },
    recheck(event,context) {
      const state = get(context);
      const file = state.inputs.get(event.toolCallId)?.file;
      if (file && event.toolName !== 'read' && state.versions.has(file) && stamp(file) !== state.versions.get(file)) {
        throw Error('文件自上次读取后已变化，请重新读取再修改');
      }
      const reason = refusal(state.policy, event.toolName,event.input,context.cwd);
      if (reason) throw Error(reason);
    },
  };
}
