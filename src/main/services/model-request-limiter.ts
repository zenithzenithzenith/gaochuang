/** Abort-aware FIFO. Queue time is not charged to the provider's request timeout. */
export function createModelRequestLimiter(limit: number) {
  let running = 0;
  const queued: Array<() => void> = [];
  return function run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('Model request cancelled'));
      const abort = () => {
        const index = queued.indexOf(start);
        if (index >= 0) queued.splice(index, 1);
        reject(new Error('Model request cancelled'));
      };
      const start = () => {
        signal?.removeEventListener('abort', abort);
        running += 1;
        void Promise.resolve().then(task).then(resolve, reject).finally(() => {
          running -= 1;
          queued.shift()?.();
        });
      };
      if (running < limit) start();
      else {
        queued.push(start);
        signal?.addEventListener('abort', abort, { once: true });
      }
    });
  };
}
