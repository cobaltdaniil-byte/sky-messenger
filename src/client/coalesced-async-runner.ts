export interface CoalescedAsyncRunner {
  run(task: () => Promise<void>): Promise<void>;
}

/**
 * Runs one async task at a time and coalesces overlapping requests into
 * exactly one follow-up run. This prevents a poll/foreground event arriving
 * during an in-flight network request from being silently discarded.
 */
export function createCoalescedAsyncRunner(): CoalescedAsyncRunner {
  let running = false;
  let requested = false;
  let current: Promise<void> | null = null;

  return {
    run(task) {
      if (running) {
        requested = true;
        return current ?? Promise.resolve();
      }

      running = true;
      current = (async () => {
        try {
          do {
            requested = false;
            await task();
          } while (requested);
        } finally {
          running = false;
          current = null;
        }
      })();
      return current;
    },
  };
}
