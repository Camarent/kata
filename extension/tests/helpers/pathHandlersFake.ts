import { vi } from "vitest";
import type { PathOut } from "../../src/coreClientPath";
import type { PanelHandlers } from "../../src/types";

type PathHandlerNames =
  | "onOpenPath"
  | "onClosePath"
  | "onRetryPath"
  | "onPlanPath"
  | "onSaveOutline"
  | "onStartPath"
  | "onEditOutline"
  | "onCancelOutline"
  | "onOpenLesson"
  | "onAnswerCheck";

/** The course path handlers of a full panel handler set, for tests that never open a path: a call that needs a reply rejects. */
export function fakePathHandlers(): Pick<PanelHandlers, PathHandlerNames> {
  const unused = (): Promise<never> => Promise.reject(new Error("path handler not faked"));
  return {
    onOpenPath: vi.fn(async () => {}),
    onClosePath: vi.fn(),
    onRetryPath: vi.fn(async () => {}),
    onPlanPath: vi.fn(async () => {}),
    onSaveOutline: vi.fn(async () => {}),
    onStartPath: vi.fn(async () => {}),
    onEditOutline: vi.fn(),
    onCancelOutline: vi.fn(),
    onOpenLesson: vi.fn((): Promise<PathOut> => unused()),
    onAnswerCheck: vi.fn(unused),
  };
}
