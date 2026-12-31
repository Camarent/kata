import { vi } from "vitest";
import type { DailyApi } from "../../src/ui/card/cardDaily";

/** A DailyApi whose calls are vi.fn() stubs; a test passes the calls it asserts on in `overrides`. */
export function fakeDailyApi(overrides: Partial<DailyApi> = {}): DailyApi {
  return {
    getStudyDaily: vi.fn(),
    answerStudyDailyItem: vi.fn(),
    getStudyGrade: vi.fn(),
    ...overrides,
  };
}
