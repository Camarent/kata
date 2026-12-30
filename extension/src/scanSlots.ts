import { SCAN_CANCELLED } from "./config";

/** Shared extract slots over all scans: `run` starts a task when a slot is free and resolves with its result. */
export interface ScanSlots {
  /**
   * Runs `task` in a slot of `tabId`'s page. The task starts only when its slot is granted. An aborted waiter
   * leaves the queue and rejects with the cancel reason; its task never starts.
   */
  run<T>(tabId: number, task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

/** One task waiting for a slot. */
interface Waiter {
  tabId: number;
  /** Starts the task; the slot is already taken for it. */
  grant: () => void;
}

/**
 * Creates the slot set: at most `limit` tasks run at once. A freed slot goes to the oldest waiter of the active
 * tab, else to the oldest waiter. `activeTab` is read when a slot frees; a failed read counts as no active tab.
 */
export function createScanSlots(limit: number, activeTab: () => Promise<number | undefined>): ScanSlots {
  let busy = 0;
  const waiters: Waiter[] = [];

  // A task that ends frees its slot, also when it throws; the freed slot goes on to the next waiter.
  const execute = async <T>(task: () => Promise<T>): Promise<T> => {
    try {
      return await task();
    } finally {
      busy -= 1;
      void grantNext();
    }
  };

  // The slot is taken before the active tab is read, so no new task takes it in between.
  const grantNext = async (): Promise<void> => {
    if (busy >= limit || waiters.length === 0) return;
    busy += 1;
    const tab = await activeTab().catch((): undefined => undefined);
    const index = waiters.findIndex((waiter) => waiter.tabId === tab);
    const [waiter] = waiters.splice(index === -1 ? 0 : index, 1);
    if (waiter === undefined) {
      busy -= 1;
      return;
    }
    waiter.grant();
  };

  return {
    run: <T>(tabId: number, task: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
      if (signal?.aborted === true) return Promise.reject(new Error(SCAN_CANCELLED));
      if (busy < limit && waiters.length === 0) {
        busy += 1;
        return execute(task);
      }
      return new Promise<T>((resolve, reject) => {
        const onAbort = (): void => {
          const index = waiters.indexOf(waiter);
          if (index === -1) return;
          waiters.splice(index, 1);
          reject(new Error(SCAN_CANCELLED));
        };
        const waiter: Waiter = {
          tabId,
          grant: () => {
            signal?.removeEventListener("abort", onAbort);
            execute(task).then(resolve, reject);
          },
        };
        waiters.push(waiter);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  };
}
