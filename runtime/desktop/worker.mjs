/** One operation per Node process. Only structured IPC reaches the desktop. */
import { execute } from './commands.mjs';

const controller = new AbortController();
process.once('disconnect', () => controller.abort());
process.once('message', async request => {
  const send = message => { if (process.connected) process.send(message); };
  process.once('message', message => {
    if (message.kind === 'cancel') controller.abort();
  });
  try {
    const result = await execute(request, controller.signal, {
      onDelta: text => send({ type: 'delta', text }),
      onUrl: url => send({ type: 'url', url }),
    });
    send({ type: 'done', result });
  } catch (error) {
    send({ type: 'error', message: controller.signal.aborted ? '已取消' : error.message });
  } finally {
    if (process.connected) process.disconnect();
  }
});
