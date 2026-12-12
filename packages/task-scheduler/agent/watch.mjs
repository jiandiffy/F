/** A passive log subscription never executes or signals the monitored job. */
import { randomUUID } from 'node:crypto';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';

export async function tailLocal(project, file, signal) {
  signal.throwIfAborted();
  const root = await realpath(project);
  const target = await realpath(path.resolve(root,file));
  if (!target.startsWith(root + path.sep)) throw Error('日志超出项目目录');
  const stream = await open(target,'r');
  try {
    const status = await stream.stat();
    if (!status.isFile()) throw Error('请选择普通文件');
    const buffer = Buffer.alloc(Math.min(status.size,65536));
    const {bytesRead} = await stream.read(buffer,0,buffer.length,status.size - buffer.length);
    return buffer.subarray(0,bytesRead).toString('utf8');
  } finally { await stream.close(); }
}

export class LogWatch {
  constructor(store, read, notify, now = Date.now) {
    this.store = store;
    this.read = read;
    this.notify = notify;
    this.now = now;
    this.requests = new Map();
    this.closed = false;
  }
  async subscribe({ title, file, failed, completed, until, everyMs = 30000, failuresOnly = true }, owner) {
    if (!owner || !title?.trim() || !file || path.isAbsolute(file) || file.split('/').includes('..') ||
        !failed?.trim() || !completed?.trim() || failed === completed || !(Date.parse(until) > this.now()) ||
        !Number.isSafeInteger(everyMs) || everyMs < 5000) throw Error('请指定项目内日志、完成和失败标记、观察截止时间');
    const job = {id:randomUUID(),owner,title,file,failed,completed,until,everyMs,failuresOnly,status:'watching',next:this.now()};
    return this.store.transaction(rows => {
      const existing = rows.find(row=>row.owner===owner && row.status==='watching' && row.file===file &&
        row.completed===completed && row.failed===failed);
      if (existing) return existing;
      rows.push(job);
      return job;
    });
  }
  async cancel(id,owner) {
    const row = await this.store.transaction(rows=>{
      const job = rows.find(r=>r.owner===owner && r.id===id);
      if (!job) throw Error('本会话没有这条观察记录');
      if (job.status === 'watching') job.status = 'cancelled';
      return job;
    });
    this.requests.get(id)?.abort();
    return row;
  }
  async list(owner) {
    return this.store.transaction(rows=>rows.filter(r=>r.owner === owner));
  }
  async tick(owner) {
    if (!owner || this.closed) return;
    const due = await this.store.transaction(rows=>{
      const jobs = rows.filter(r=>r.owner===owner && r.status==='watching' && Math.min(r.next,Date.parse(r.until)) <= this.now()).slice(0,4);
      for (const job of jobs) job.next = this.now() + job.everyMs;
      return jobs;
    });
    await Promise.all(due.map(async job=>{
      if (this.closed) return;
      const controller = new AbortController();
      this.requests.set(job.id,controller);
      let status = 'watching', reachable = true;
      try {
        if (this.now() >= Date.parse(job.until)) status = 'expired';
        else {
          const content = await this.read(job.file,controller.signal);
          const failed = content.lastIndexOf(job.failed), done = content.lastIndexOf(job.completed);
          if (failed > done) status = 'failed';
          if (done > failed) status = 'completed';
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        // Lost access to a log says nothing about the outcome of the job.
        reachable = false;
      } finally { this.requests.delete(job.id); }
      if (this.closed) return;
      const report = await this.store.transaction(rows=>{
        const current = rows.find(row=>row.id===job.id);
        if (!current || current.status !== 'watching') return;
        current.status = status;
        current.reachable = reachable;
        if (reachable) current.lastObserved = this.now();
        if (status === 'failed' || (status==='completed' && !current.failuresOnly)) {
          current.reported = this.now();
          return current;
        }
      });
      if (report && !this.closed) this.notify(report);
    }));
  }
  stop() {
    this.closed = true;
    for (const request of this.requests.values()) request.abort();
  }
}
