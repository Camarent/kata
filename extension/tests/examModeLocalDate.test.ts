import { describe, expect, it } from "vitest";
import { localDateIso } from "../src/sidepanelBoot";

describe("localDateIso", () => {
  it("zero-pads month and day", () => {
    expect(localDateIso(new Date(2026, 0, 5, 12, 0))).toBe("2026-01-05");
  });

  it("uses the local day just after local midnight, not the UTC day", () => {
    // In a zone ahead of UTC, 00:30 local is still the previous day in UTC.
    expect(localDateIso(new Date(2026, 10, 30, 0, 30))).toBe("2026-11-30");
  });

  it("uses the local day just before local midnight", () => {
    // In a zone behind UTC, 23:30 local is already the next day in UTC.
    expect(localDateIso(new Date(2026, 10, 30, 23, 30))).toBe("2026-11-30");
  });
});
