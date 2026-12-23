// Runs work again at once while it finds something, else after the interval.
// ranAt: when it last came round, which says whether it is still working.
export function every(
  name: string,
  intervalMs: number,
  work: () => Promise<number | void>,
): { stop: () => Promise<void>; ranAt: () => number } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  let ran = Date.now();
  const run = async () => {
    try {
      while (!stopped && ((await work()) ?? 0) > 0) ran = Date.now();
      ran = Date.now();
    } catch (err) {
      process.stderr.write(`${name} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    }
    if (!stopped) timer = setTimeout(() => (running = run()), intervalMs);
  };
  running = run();
  return {
    ranAt: () => ran,
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
