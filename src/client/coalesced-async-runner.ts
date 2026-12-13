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


export interface KeyedCoalescedAsyncRunner<K> {
  run(key: K, task: () => Promise<void>): Promise<void>;
}

/**
 * Coalesces duplicate work for the same key without serializing unrelated
 * conversations. MLS inbox sync for group A must never hold group B's slot.
 */
export function createKeyedCoalescedAsyncRunner<K>(): KeyedCoalescedAsyncRunner<K> {
  const runners = new Map<K, CoalescedAsyncRunner>();
  return {
    run(key, task) {
      let runner = runners.get(key);
      if (!runner) {
        runner = createCoalescedAsyncRunner();
        runners.set(key, runner);
      }
      return runner.run(task);
    },
  };
}
