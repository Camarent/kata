import { describe, expect, it } from "vitest";
import {
  ExamModeFlag,
  type ExamSessionReply,
  type StorageChangeSource,
} from "../src/examMode";
import type { StorageArea } from "../src/tokenStore";

/** In-memory stand-in for chrome.storage.local. */
function fakeArea(initial: Record<string, unknown> = {}): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    async get(key: string) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
    async remove(key: string) {
      delete data[key];
    },
  };
}

/** Fake chrome.storage.onChanged: fire() plays the role of another tab writing the key. */
function fakeChanges(): StorageChangeSource & {
  fire(changes: Record<string, { newValue?: unknown }>): void;
} {
  const listeners: Array<(changes: Record<string, { newValue?: unknown }>) => void> = [];
  return {
    addListener(listener) {
      listeners.push(listener);
    },
    fire(changes) {
      for (const listener of listeners) listener(changes);
    },
  };
}

const reply: ExamSessionReply = {
  sessionId: "sess-1",
  startedAt: 1_000,
  lastActivityAt: 1_000,
  idleTimeoutSeconds: 60,
};
const TIMEOUT_MS = 60 * 1000;

describe("ExamModeFlag", () => {
  it("is on after set and reads on", async () => {
    const area = fakeArea();
    const flag = new ExamModeFlag(area, fakeChanges());
    await flag.set(reply);
    expect(flag.isOn(1_000)).toBe(true);
    expect(area.data["kata.examMode"]).toEqual(reply);
  });

  it("is off when nothing is stored", async () => {
    const flag = new ExamModeFlag(fakeArea(), fakeChanges());
    await flag.load();
    expect(flag.isOn(1_000)).toBe(false);
  });

  it("is off after clear", async () => {
    const area = fakeArea();
    const flag = new ExamModeFlag(area, fakeChanges());
    await flag.set(reply);
    await flag.clear();
    expect(flag.isOn(1_000)).toBe(false);
    expect(area.data).not.toHaveProperty("kata.examMode");
  });

  it("is on just before the idle timeout and off at the boundary", async () => {
    const flag = new ExamModeFlag(fakeArea(), fakeChanges());
    await flag.set(reply);
    expect(flag.isOn(1_000 + TIMEOUT_MS - 1)).toBe(true);
    expect(flag.isOn(1_000 + TIMEOUT_MS)).toBe(false);
    expect(flag.expired(1_000 + TIMEOUT_MS)).toBe(true);
  });

  it("touch moves the idle deadline forward", async () => {
    const flag = new ExamModeFlag(fakeArea(), fakeChanges());
    await flag.set(reply);
    await flag.touch(30_000);
    expect(flag.isOn(1_000 + TIMEOUT_MS)).toBe(true);
    expect(flag.isOn(30_000 + TIMEOUT_MS)).toBe(false);
  });

  it("sees a change written by another tab", async () => {
    const area = fakeArea();
    const changes = fakeChanges();
    const flag = new ExamModeFlag(area, changes);
    expect(flag.isOn(1_000)).toBe(false);
    changes.fire({ "kata.examMode": { newValue: reply } });
    expect(flag.isOn(1_000)).toBe(true);
    changes.fire({ "kata.examMode": {} });
    expect(flag.isOn(1_000)).toBe(false);
  });

  it("restart: a new instance on the same storage restores the flag on load", async () => {
    const area = fakeArea();
    await new ExamModeFlag(area, fakeChanges()).set(reply);
    const restarted = new ExamModeFlag(area, fakeChanges());
    expect(restarted.isOn(1_000)).toBe(false);
    await restarted.load();
    expect(restarted.isOn(1_000)).toBe(true);
  });

  it("loads a malformed value as off", async () => {
    const flag = new ExamModeFlag(fakeArea({ "kata.examMode": { sessionId: 7 } }), fakeChanges());
    await flag.load();
    expect(flag.isOn(1_000)).toBe(false);
  });
});
