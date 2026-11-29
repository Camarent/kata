import type { StorageArea } from "./tokenStore";

/** Storage key holding the exam-mode flag as one value. */
export const EXAM_MODE_KEY = "kata.examMode";

/** The exam session as the core replies to start it. Times are epoch milliseconds. */
export interface ExamSessionReply {
  sessionId: string;
  startedAt: number;
  lastActivityAt: number;
  idleTimeoutSeconds: number;
}

/**
 * Stored flag value. It holds no question or answer text, ever: only the ids and clock
 * fields needed to decide whether exam mode is still on.
 */
export type ExamModeValue = ExamSessionReply;

/** Subset of chrome.storage.onChanged used here; injected so tests can fake it. */
export interface StorageChangeSource {
  addListener(listener: (changes: Record<string, { newValue?: unknown }>) => void): void;
}

/** True when value has the ExamModeValue shape. */
function isExamModeValue(value: unknown): value is ExamModeValue {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.sessionId === "string" &&
    typeof v.startedAt === "number" &&
    typeof v.lastActivityAt === "number" &&
    typeof v.idleTimeoutSeconds === "number"
  );
}

/**
 * Exam-mode flag shared by every tab through extension storage.
 * isOn() is sync and reads the cache filled by load(), set(), clear() and storage changes.
 */
export class ExamModeFlag {
  private cached: ExamModeValue | null = null;

  constructor(
    private readonly area: StorageArea,
    changes: StorageChangeSource,
  ) {
    changes.addListener((changed) => {
      const change = changed[EXAM_MODE_KEY];
      if (change === undefined) return;
      this.cached = isExamModeValue(change.newValue) ? change.newValue : null;
    });
  }

  /** Reads the flag from storage once and caches it. A malformed value counts as off. */
  async load(): Promise<void> {
    const items = await this.area.get(EXAM_MODE_KEY);
    const value = items[EXAM_MODE_KEY];
    this.cached = isExamModeValue(value) ? value : null;
  }

  /** The cached flag value, or null when off. Call load() first to read storage. */
  current(): ExamModeValue | null {
    return this.cached;
  }

  /** True while a session is cached and its idle timeout has not passed. */
  isOn(now: number = Date.now()): boolean {
    return this.cached !== null && !this.expired(now);
  }

  /** True when a session is cached and now - lastActivityAt has reached the idle timeout. */
  expired(now: number = Date.now()): boolean {
    const value = this.cached;
    if (value === null) return false;
    return now - value.lastActivityAt >= value.idleTimeoutSeconds * 1000;
  }

  /** Turns the flag on from the core reply to starting a session. */
  async set(session: ExamSessionReply): Promise<void> {
    const value: ExamModeValue = {
      sessionId: session.sessionId,
      startedAt: session.startedAt,
      lastActivityAt: session.lastActivityAt,
      idleTimeoutSeconds: session.idleTimeoutSeconds,
    };
    await this.area.set({ [EXAM_MODE_KEY]: value });
    this.cached = value;
  }

  /** Turns the flag off, in every tab. */
  async clear(): Promise<void> {
    await this.area.remove(EXAM_MODE_KEY);
    this.cached = null;
  }

  /** Records activity at now. No-op when no session is cached. Callers check expired() first. */
  async touch(now: number = Date.now()): Promise<void> {
    const value = this.cached;
    if (value === null) return;
    const next: ExamModeValue = { ...value, lastActivityAt: now };
    await this.area.set({ [EXAM_MODE_KEY]: next });
    this.cached = next;
  }
}
