import type { PanelMessage, ReviewState } from "../messages";

/** One concept a menu changed, with the state it had before the change. */
interface ConceptChange {
  conceptId: number;
  previous: ReviewState;
}

/** The last state change of the hover, block or image menus: its label and the states Undo restores. */
export interface LastAction {
  label: string;
  changes: readonly ConceptChange[];
}

/**
 * The one record of the page's concept states: the last action (the pin's Undo reads it and empties it)
 * and the state each concept holds now, seeded from the scan and set by every menu change.
 */
export interface LastActionStore {
  current(): LastAction | null;
  record(action: LastAction): void;
  /** Empties the record and puts each concept of it back to its previous state. */
  take(): LastAction | null;
  /** The state the page holds for a concept; undefined for a concept the page has not seen. */
  stateOf(conceptId: number): ReviewState | undefined;
  /** Sets the state the page holds for one concept after a menu change (setConcepts); a scan uses seedAll instead. */
  seed(conceptId: number, state: ReviewState): void;
  /** Sets the states of many concepts at once and calls listeners once; a scan attach seeds every concept it lists. */
  seedAll(seeds: { conceptId: number; state: ReviewState }[]): void;
  /** Calls listener after each record, take or seed; returns the function that removes it. */
  subscribe(listener: () => void): () => void;
  /**
   * Calls listener with each state a menu change sets or Undo restores; a scan seed never calls it.
   * Returns the function that removes it.
   */
  onUserState(listener: (conceptId: number, state: ReviewState) => void): () => void;
}

/** Records only actions that changed at least one concept; an empty change list is not an action. */
export function createLastActionStore(): LastActionStore {
  let last: LastAction | null = null;
  const states = new Map<number, ReviewState>();
  const listeners = new Set<() => void>();
  const userListeners = new Set<(conceptId: number, state: ReviewState) => void>();
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const notifyUser = (conceptId: number, state: ReviewState): void => {
    for (const listener of userListeners) listener(conceptId, state);
  };
  return {
    current: () => last,
    record(action) {
      if (action.changes.length === 0) return;
      last = action;
      notify();
    },
    take() {
      const taken = last;
      last = null;
      for (const change of taken?.changes ?? []) {
        states.set(change.conceptId, change.previous);
        notifyUser(change.conceptId, change.previous);
      }
      notify();
      return taken;
    },
    stateOf: (conceptId) => states.get(conceptId),
    seed(conceptId, state) {
      states.set(conceptId, state);
      notifyUser(conceptId, state);
      notify();
    },
    seedAll(seeds) {
      if (seeds.length === 0) return;
      for (const { conceptId, state } of seeds) states.set(conceptId, state);
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onUserState(listener) {
      userListeners.add(listener);
      return () => {
        userListeners.delete(listener);
      };
    },
  };
}

/** The panel messages that put every concept of `action` back to its previous state. */
export function undoMessages(action: LastAction): PanelMessage[] {
  return action.changes.map((change) => ({
    type: "panel:setConcept",
    conceptId: change.conceptId,
    state: change.previous,
  }));
}

/** Timer source; injected so tests drive time by hand. */
export interface Clock {
  setTimeout(run: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

const SYSTEM_CLOCK: Clock = {
  setTimeout: (run, ms) => window.setTimeout(run, ms),
  clearTimeout: (handle) => window.clearTimeout(handle),
};

export interface DeferredCommit {
  /** True until the commit has run or undo has been taken. */
  readonly pending: boolean;
  /** Cancels the commit and returns true the first time only; later calls return false. */
  undo(): boolean;
}

/**
 * Runs commit after windowMs unless undo() is called first. Commit runs at most once and undo
 * takes effect at most once.
 */
export function deferCommit(commit: () => void, windowMs: number, clock: Clock = SYSTEM_CLOCK): DeferredCommit {
  let pending = true;
  const handle = clock.setTimeout(() => {
    if (!pending) return;
    pending = false;
    commit();
  }, windowMs);
  return {
    get pending() {
      return pending;
    },
    undo(): boolean {
      if (!pending) return false;
      pending = false;
      clock.clearTimeout(handle);
      return true;
    },
  };
}
