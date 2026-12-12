import { LogWatch, tailLocal } from './watch.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { atomicJSON, applicationData, withLock } from '../../data-base/agent/store.mjs';
import { command } from '../../data-base/agent/providers.mjs';
import { result, objectSchema, stringSchema } from '../../../runtime/harness/src/core/kernel.mjs';

export class TaskScheduler {
  constructor(directory = process.env.F_TASK_DIRECTORY ?? path.join(applicationData(), 'applications/task-scheduler'), { run = command, now = Date.now } = {}) {
    this.file = path.join(directory, 'tasks.json'); this.run = run; this.now = now; this.active = new Map(); this.stopped = false;
  }
  async transaction(change) {
    return withLock(this.file + '.lock', async () => {
      let tasks;
      try { tasks = JSON.parse(await readFile(this.file, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; tasks = []; }
      if (!Array.isArray(tasks)) throw Error('Invalid task database; existing data was preserved');
      const before = JSON.stringify(tasks), value = await change(tasks);
      if (JSON.stringify(tasks) !== before) await atomicJSON(this.file, tasks);
      return value;
    });
  }
  async add({ title, at, everyMs, argv, cwd, owner }) {
    if (!title?.trim() || !Number.isFinite(Date.parse(at)) || !Array.isArray(argv) || !argv.length || argv.some(s => typeof s !== 'string' || s.includes('\0')) || !path.isAbsolute(cwd) || (everyMs !== undefined && (!Number.isSafeInteger(everyMs) || everyMs < 1000))) throw Error('Task needs a title, ISO time, argv, absolute cwd, and optional interval >= 1000 ms');
    const task = { id: randomUUID(), owner, title, at, everyMs, argv, cwd, status: 'scheduled' };
    await this.transaction(tasks => { tasks.push(task); }); return task;
  }
  list() { return this.transaction(tasks => structuredClone(tasks)); }
  async cancel(id,owner) {
    const value = await this.transaction(tasks => { const task = tasks.find(t => t.id === id); if (!task || (task.owner && task.owner !== owner)) throw Error('Unknown task'); task.status = 'cancelled'; return { ...task }; });
    this.active.get(id)?.abort(); return value;
  }
  async tick() {
    if (this.stopped) return;
    const due = await this.transaction(tasks => {
      for (const task of tasks.filter(t => t.status === 'running' && t.ownerPID)) {
        try { process.kill(task.ownerPID, 0); }
        catch (error) { if (error.code !== 'ESRCH') throw error; task.status = 'interrupted'; task.error = 'Previous F process exited; command was not replayed'; }
      }
      const due = tasks.filter(t => t.status === 'scheduled' && Date.parse(t.at) <= this.now()).slice(0, 4);
      for (const task of due) { task.status = 'running'; task.ownerPID = process.pid; task.startedAt = new Date(this.now()).toISOString(); }
      return structuredClone(due);
    });
    await Promise.all(due.map(async task => {
      const controller = new AbortController(); this.active.set(task.id, controller);
      let output = '', error;
      try {
        const current = await this.transaction(tasks => tasks.find(t => t.id === task.id).status);
        if (this.stopped || current === 'cancelled') controller.abort();
        controller.signal.throwIfAborted();
        output = await this.run(task.argv[0], task.argv.slice(1), { cwd: task.cwd, signal: controller.signal, timeout: 300000 });
      }
      catch (failure) { error = failure.message; }
      finally { this.active.delete(task.id); }
      await this.transaction(tasks => {
        const current = tasks.find(t => t.id === task.id);
        if (current.status === 'cancelled') return;
        current.output = String(output).slice(-12000); current.error = error; current.finishedAt = new Date(this.now()).toISOString();
        current.status = error ? 'failed' : task.everyMs ? 'scheduled' : 'completed';
        if (!error && task.everyMs) current.at = new Date(this.now() + task.everyMs).toISOString();
      });
    }));
  }
  async stop() { this.stopped = true; for (const controller of this.active.values()) controller.abort(); }
}

export async function mountTaskScheduler(ctx, options = {}) {
  await ctx.plugin({ name: 'f-task-scheduler', inject: ['tools', 'systemPrompt','host'], apply(scope) {
    const scheduler = new TaskScheduler(options.directory, options); let running, closed = false;
    scope.provide('taskScheduler', scheduler);
    const remote = process.env.F_REMOTE_PROJECT && JSON.parse(process.env.F_REMOTE_PROJECT);
    const watchDirectory = path.join(process.env.F_CONVERSATION_DIR ?? options.directory ?? path.dirname(scheduler.file),'harness/log-watches');
    const records = new TaskScheduler(watchDirectory,options);
    let active, nextObservation = Infinity, displayed;
    const owner = context => context.sessionManager.getSessionId();
    const watches = new LogWatch(records, (file,signal) => {
      if (remote) return scope.get('fs').tailProjectLog(file,signal);
      return tailLocal(active.cwd,file,signal);
    }, job => {
      if (active && owner(active) === job.owner) active.ui?.notify?.(job.title + (job.status==='failed' ? ' · 失败' : ' · 已完成') + ' · ' + job.file, job.status==='failed' ? 'error' : 'info');
    });
    async function refresh(context) {
      active = context;
      const items = (await watches.list(owner(context))).filter(row => row.status === 'watching');
      if (context !== active) return;
      nextObservation = Math.min(...items.map(row=>Math.min(row.next,Date.parse(row.until))));
      const summary = JSON.stringify(items.map(({id,title})=>({id,title})));
      if (summary !== displayed) context.ui?.setStatus?.('f-watches',summary);
      displayed = summary;
    }
    if (!Number(process.env.F_AGENT_DEPTH ?? 0)) {
      scope.host.on(scope,'session_start',(_event,context)=>refresh(context));
      scope.host.on(scope,'session_before_switch',()=>{ active = undefined; nextObservation = Infinity; displayed = undefined; });
      scope.host.on(scope,'input',async(event,context)=>{
        if (!['interactive','rpc'].includes(event.source)) return;
        const match = /^\/unwatch ([a-f0-9-]{36})$/.exec(event.text);
        if (!match) return;
        try { await watches.cancel(match[1],owner(context)); await refresh(context); }
        catch (error) { context.ui?.notify?.(error.message,'error'); }
        return {action:'handled'};
      });
    }
    async function tick() {
      if (Number(process.env.F_AGENT_DEPTH ?? 0)) return;
      if (active && nextObservation <= Date.now()) {
        const current = active;
        await watches.tick(owner(current));
        if (current === active) await refresh(current);
      }
      await scheduler.tick();
    }
    scope.effect(() => {
      const timer = setInterval(() => {
        if (running || closed) return;
        running = tick().catch(error => { scope.logger?.warn?.(error.message); }).finally(() => { running = null; });
      }, 1000); timer.unref();
      return async () => { closed = true; clearInterval(timer); watches.stop(); await scheduler.stop(); await running; };
    });
    scope.tools.register({ name: 'task_scheduler', label: '定时任务', capability: { name: 'task-scheduler', description: '定时命令与本机或 SSH 项目日志观察。' },
      description: 'Schedule a user-requested local command with argv, an ISO at timestamp and optional everyMs. Tasks execute while F is running. For passive monitoring use watch with a per-job project-relative log file, distinct literal failed and completed markers, ISO until and optional failuresOnly. Only the latest 64 KiB is read. list and cancel retain history. Never replay an interrupted command.',
      parameters: objectSchema({ action: { type: 'string', enum: ['list', 'add', 'watch', 'cancel'] }, file:stringSchema, failed:stringSchema, completed:stringSchema, until:stringSchema, failuresOnly:{type:'boolean'}, title: stringSchema, at: stringSchema, everyMs: { type: 'integer', minimum: 1000 }, argv: { type: 'array', items: stringSchema }, id: stringSchema }, ['action']),
      async execute(_id, args, _signal, _update, context) {
        const id = owner(context);
        const subscriptions = await watches.list(id);
        if (args.action === 'list') return result([...(await scheduler.list()).filter(t=>!t.owner || t.owner === id),...subscriptions]);
        if (args.action === 'cancel') {
          if (subscriptions.some(row=>row.id===args.id)) {
            const job = await watches.cancel(args.id,id);
            await refresh(context);
            return result(job);
          }
          return result(await scheduler.cancel(args.id,id));
        }
        if (Number(process.env.F_AGENT_DEPTH ?? 0)) throw Error('请在主对话中创建后台任务');
        if (remote && args.action !== 'watch') throw Error('远程项目只支持观察日志');
        const details = args.action === 'watch'
          ? [args.title,remote?.cwd ?? context.cwd,args.file,'完成标记 ' + args.completed,'失败标记 ' + args.failed,'截止 ' + args.until, '每 ' + (args.everyMs ?? 30000) / 1000 + ' 秒只读检查']
          : [args.title,context.cwd,JSON.stringify(args.argv),args.at,args.everyMs ? '重复间隔 ' + args.everyMs + ' 毫秒' : '单次执行'];
        if (!await context.ui?.confirm?.('允许后台任务？', details.join('\n'),{signal:_signal,timeout:120000})) throw Error('未授权创建后台任务');
        _signal?.throwIfAborted();
        if (args.action === 'watch') {
          const job = await watches.subscribe(args,id);
          await refresh(context);
          return result(job);
        }
        return result(await scheduler.add({ ...args, owner:id, cwd:context.cwd }));
      } });
  } });
}
