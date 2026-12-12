/** Run independent read-only investigations through the existing child manager. */
import { randomUUID } from 'node:crypto';
import { objectSchema, stringSchema } from '../../../runtime/harness/src/core/kernel.mjs';

const evidence = { type:'array', items:stringSchema };
const answer = objectSchema({ finding:stringSchema, evidence, uncertainty:stringSchema, next:stringSchema });
const clean = value => value.trim().replace(/\s+/gu,' ').toLowerCase();
const clip = (text, length) => text.length <= length ? text : text.slice(0,length) + '…';

export const directionsSchema = {
  type:'array', minItems:2, maxItems:6,
  items:objectSchema({ label:{...stringSchema,maxLength:60}, question:{...stringSchema,maxLength:1600} }),
  description:'Two to six distinct, independently answerable questions. Read-only. At most two run together. Returns one ordered report with evidence and uncertainty per question.',
};

/** Keep partial findings on individual failures. Never launch queued work after cancellation. */
export async function explore(manager, parent, directions, signal, publish) {
  if (!Array.isArray(directions) || directions.length < 2 || directions.length > 6) throw Error('请提供 2 至 6 个探索方向');
  for (const field of ['label','question']) {
    const keys = directions.map(d => clean(d[field]));
    if (keys.some(k => !k) || new Set(keys).size !== keys.length) throw Error('探索方向不能为空或重复');
  }
  const group = randomUUID();
  const rows = directions.map(d => ({label:d.label,state:'queued'}));
  const reports = [];
  const notify = () => publish?.(rows.map((row,index) => ({...row,...reports[index]})));
  let cursor = 0;
  const worker = async () => {
    while (cursor < rows.length && !signal?.aborted) {
      const index = cursor++;
      const row = rows[index];
      const question = directions[index].question;
      const started = performance.now();
      try {
        row.state = 'running';
        notify();
        const activation = await manager.startActivation({
          label:row.label, delivery:'caller', signal,
          request:{
            parent, exploration:group, maxDepth:1, outputSchema:answer,
            prompt:[{type:'text',text:'独立核查这一个问题。只读取资料，不执行命令。用文件行号或出处支撑发现，列出反例、未知项与下一步。没有证据请明确说明。\n' + question}],
            started(id) { row.childId = id; notify(); },
          },
        });
        const value = await activation.result;
        if (signal?.aborted || value.stopReason === 'aborted') row.state = 'aborted';
        else if (value.stopReason !== 'completed' || !value.structured) row.state = 'error';
        else {
          const {finding,evidence,uncertainty,next} = value.structured;
          row.state = 'completed';
          reports[index] = {finding:clip(finding,1400),evidence:evidence.slice(0,6).map(s=>clip(s,320)),
            uncertainty:clip(uncertainty,500),next:clip(next,400)};
        }
      } catch (error) {
        row.state = signal?.aborted ? 'aborted' : 'error';
        if (!signal?.aborted) manager.ctx.logger.warn(error.message);
      } finally {
        row.elapsedMs = Math.round(performance.now() - started);
        notify();
      }
    }
  };
  notify();
  await Promise.all([worker(),worker()]);
  for (const row of rows) if (row.state === 'queued') row.state = 'aborted';
  notify();
  return { group, completed:rows.filter(r=>r.state === 'completed').length,
    results:rows.map((row,i) => ({...row,...reports[i]})) };
}
