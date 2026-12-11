// Periodically marks published events that already ended as finished.
// Safe to run on every replica: the UPDATE only touches rows still 'published'.
import { finishPastEvents } from '../services/event.service.js';

let timer = null;

export function start(intervalMs = Number(process.env.FINISH_JOB_INTERVAL_MS) || 60_000) {
  if (timer) return;
  const run = async () => {
    try {
      await finishPastEvents();
    } catch (err) {
      // TODO(later): use the shared Pino logger
      console.error({ message: 'finishEvents job failed', error: err.message });
    }
  };
  run();
  timer = setInterval(run, intervalMs);
  timer.unref(); // don't keep the process alive just for this job
}

export function stop() {
  clearInterval(timer);
  timer = null;
}
