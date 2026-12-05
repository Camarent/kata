import { describe, expect, it } from "vitest";
import { groupBySubject } from "../src/ui/panel/subjectGroups";

type Row = { readonly subject: string; readonly label: string };

function row(subject: string, label: string): Row {
  return { subject, label };
}

describe("groupBySubject", () => {
  it("merges near-duplicate headings into the group of the first one seen", () => {
    const groups = groupBySubject([row("Virtual machine", "a"), row("Virtual machines (history)", "b")]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.subject).toBe("Virtual machine");
    expect(groups[0]?.rows.map((r) => r.label)).toEqual(["a", "b"]);
  });

  it("keeps a heading apart when its words are not a prefix or subset of the other's", () => {
    const groups = groupBySubject([row("Virtual machine", "a"), row("Virtual memory", "b")]);
    expect(groups.map((g) => g.subject)).toEqual(["Virtual machine", "Virtual memory"]);
  });

  it("matches casefolded headings with punctuation stripped", () => {
    const groups = groupBySubject([row("Cache", "a"), row("CACHE!", "b")]);
    expect(groups).toHaveLength(1);
  });

  it("returns no groups for no rows", () => {
    expect(groupBySubject<Row>([])).toEqual([]);
  });

  it("titles groups only with the subjects given, never with element types", () => {
    const groups = groupBySubject([row("Virtual memory", "Encyclopedic article"), row("Paging", "Diagram caption")]);
    expect(groups.map((g) => g.subject)).toEqual(["Virtual memory", "Paging"]);
    expect(groups.map((g) => g.subject)).not.toContain("Encyclopedic article");
    expect(groups.map((g) => g.subject)).not.toContain("Diagram caption");
  });
});
