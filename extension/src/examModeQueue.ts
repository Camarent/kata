import type { ExamModeSignalIn, ExamModeSignalOutcome } from "./coreClientExamMode";

/** Final outcome of one reading. 'ended' means the core answered 409: the caller clears its exam flag. */
export type ExamModeSignalResult = "sent" | "dropped" | "ended";

/** Reported once per reading, after its final outcome. Carries no response body. */
export interface ExamModeSignalReport {
  position: number;
  outcome: ExamModeSignalResult;
}

/** Waits `ms` milliseconds. Injected so tests can fake the wait. */
export type ExamModeDelay = (ms: number) => Promise<void>;

/** Sends one reading to the core, with the session id already bound (`postSignal`). */
export type ExamModeSend = (signal: ExamModeSignalIn) => Promise<ExamModeSignalOutcome>;

/** The in-memory queue: readings are sent one at a time, in the order they were added. */
export interface ExamModeQueue {
  /** Adds one reading. Returns at once; the send runs in the background. */
  enqueue(signal: ExamModeSignalIn): void;
  /** Readings not yet at their final outcome. */
  pending(): number;
}

/** Wait before the one retry, in milliseconds. */
const RETRY_DELAY_MS = 1000;

/** Status the core answers when its signal lane is full: dropped at once, never retried. */
const LANE_FULL_STATUS = 503;

/** Status the core answers when the session has ended. */
const ENDED_STATUS = 409;

/** Result of one attempt: a final outcome, or 'retry' for a network error or a 5xx except 503. */
type AttemptResult = ExamModeSignalResult | "retry";

/** The default delay: a plain timer. */
const realDelay: ExamModeDelay = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Builds the background queue for exam-mode readings. Each reading gets one POST; a network error
 * or a 5xx other than 503 gets one more after a delay; every other answer is final at once. The
 * reading leaves memory after its final outcome, and `onOutcome` gets only its position and outcome.
 */
export function createExamModeQueue(
  send: ExamModeSend,
  onOutcome: (report: ExamModeSignalReport) => void,
  delay: ExamModeDelay = realDelay,
): ExamModeQueue {
  const memory: ExamModeSignalIn[] = [];
  let chain: Promise<void> = Promise.resolve();

  /** One POST. Reads no response body: only the status decides. */
  async function attempt(signal: ExamModeSignalIn): Promise<AttemptResult> {
    try {
      const res = await send(signal);
      if (res.status === ENDED_STATUS) return "ended";
      if (res.status >= 200 && res.status < 300) return "sent";
      if (res.status >= 500 && res.status !== LANE_FULL_STATUS) return "retry";
      return "dropped";
    } catch {
      return "retry";
    }
  }

  /** Sends one reading with at most one retry, then reports its final outcome and forgets it. */
  async function deliver(signal: ExamModeSignalIn): Promise<void> {
    let result = await attempt(signal);
    if (result === "retry") {
      await delay(RETRY_DELAY_MS);
      result = await attempt(signal);
    }
    const outcome: ExamModeSignalResult = result === "retry" ? "dropped" : result;
    memory.splice(memory.indexOf(signal), 1);
    onOutcome({ position: signal.position, outcome });
  }

  return {
    enqueue(signal) {
      memory.push(signal);
      // A throw from onOutcome must not stop the readings behind it.
      chain = chain.then(() => deliver(signal)).catch(() => undefined);
    },
    pending() {
      return memory.length;
    },
  };
}
