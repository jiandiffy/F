/** Explicit deep tasks share the session's transaction lock with goal state. */
import { randomUUID } from 'node:crypto';
import { boundedReport } from './state.mjs';

const pending = task => task.done.length < task.steps.length;
const header = ({id,title,revision,steps,done}) => ({id,title,revision,step:steps[done.length]});
const list = db => (db.tasks ?? []).filter(pending).map(header);
const get = (db,id) => {
  const task = db.tasks?.find(item=>item.id===id);
  if (!task || !pending(task)) throw Error('找不到待继续的任务，请检查任务列表');
  return task;
};

function display(context,view) {
  context.ui?.setStatus?.('f-tasks', JSON.stringify(view.open));
  const task = view.task;
  if (task) context.ui?.setStatus?.('f-steps', JSON.stringify(task.steps.map((step,i) => {
    const entry = task.done[i];
    return entry ? '✓ ' + step + ' · ' + entry.tool + ' · ' + entry.note
      : (i === task.done.length ? '› ' : '  ') + step;
  })));
}

/** Restore only a user-selected task. An unrelated turn has no active plan. */
export async function restoreTask(store, context, id) {
  const db = await store.read();
  const task = id && get(db,id);
  display(context,{task,open:list(db)});
  return task;
}

/** Save tool identifiers for evidence. Raw arguments and output remain in Pi. */
export async function observeTask(store,id,event) {
  if (event.isError || !event.toolCallId || !event.toolName || event.toolName === 'bus') return;
  await store.mutate(db=>{
    const task = db.tasks?.find(item=>item.id===id);
    if (!task || !pending(task)) return;
    task.recent.push({call:event.toolCallId,tool:event.toolName});
    task.recent = task.recent.slice(-8);
  });
}

/** A revision represents one ordered checkpoint. Each step needs a new successful tool call. */
export async function updateTask(store,context,state,args) {
  if (args.action === 'tasks') {
    const db = await store.read();
    return {open:list(db),task:db.tasks?.find(task=>task.id===state.taskId)};
  }
  if (state.policy.mode !== 'deep') throw Error('深入模式下可记录分步任务');
  const view = await store.mutate(db=>{
    db.tasks ??= [];
    let task;
    if (args.action === 'plan') {
      if (state.taskId) throw Error('本轮已有计划，请查询 tasks');
      if (!Array.isArray(args.steps) || args.steps.length < 2 || args.steps.length > 12) throw Error('请拆成 2 至 12 步');
      const steps = args.steps.map(step=>boundedReport(step,100,'步骤'));
      if (new Set(steps).size !== steps.length) throw Error('请合并重复步骤');
      task = {id:randomUUID(),title:boundedReport(args.title,120,'任务'),revision:1,
        steps,done:[],recent:[],limits:state.policy};
      const closed = db.tasks.filter(row=>!pending(row)).slice(-8);
      db.tasks = [...closed,...db.tasks.filter(pending),task];
    } else {
      task = get(db,state.taskId);
      if (args.taskId !== task.id || task.revision !== args.revision) throw Error('进度已变更，请重新查询 tasks');
      const receipt = task.recent.at(-1);
      if (!receipt) throw Error('当前步骤缺少成功的工具回执');
      task.done.push({...receipt,note:boundedReport(args.evidence,180,'依据')});
      task.recent = [];
      task.revision++;
    }
    return {task,open:list(db)};
  });
  state.taskId = view.task.id;
  display(context,view);
  return view.task;
}
