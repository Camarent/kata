import { afterEach, describe, expect, it, vi } from "vitest";
import type { CourseSummary } from "../src/coreClient";
import type { ReviewRow } from "../src/messages";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelState } from "../src/sidepanelState";
import type { PanelHandlers } from "../src/types";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { fakePathHandlers } from "./helpers/pathHandlersFake";
import { renderReview } from "../src/ui/panel/review";
import { renderCoursesTabParts } from "./helpers/coursesTabParts";
import { renderTracksTab, type TrackRowView } from "../src/ui/panel/tracksTab";
import { renderTrackDetail, type TrackDetailView } from "../src/ui/panel/trackDetail";
import { renderSortControl, type SortKey, type SortOrder } from "../src/ui/sortControl";

function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
  return {
    onTab: vi.fn(),
    dailyApi: fakeDailyApi(),
    onSignIn: vi.fn(),
    onDisconnect: vi.fn(),
    onChangeServer: vi.fn(),
    onCancelChange: vi.fn(),
    onKnown: vi.fn(async () => "saved" as const),
    onScan: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onSetConcept: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onOpenCourse: vi.fn(async () => {}),
    onOpenCoursePreview: vi.fn(async () => {}),
    onDeleteCourse: vi.fn(async () => {}),
    ...fakePathHandlers(),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    ...overrides,
  };
}

const course: CourseSummary = {
  id: 7,
  title: "Linear algebra",
  status: "ready",
  concept_ids: [1],
  version: 2,
  error: null,
  publish_state: "ready",
  open_url: "https://learn.invalid/courses/7",
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-02T10:00:00Z",
};

const reviewRow: ReviewRow = { conceptId: 1, label: "Recursion", state: null, evidence: "" };

const trackRow: TrackRowView = { id: 3, name: "Katas", progress: "", progressPercent: null, velocity: "", tooSlow: false };

const track: TrackDetailView = {
  name: "Katas",
  goal: "",
  deadline: "",
  progress: "",
  progressPercent: null,
  velocity: "",
  finishEarly: false,
  tooSlow: false,
  dropReason: null,
  sources: [{ label: "Lesson", added: "2026-01-01" }],
};

/** The sort row host and the control mounted in it; fails the test when either is missing. */
function mountedSortRow(root: HTMLElement): { host: HTMLElement; control: HTMLElement } {
  const hosts = root.querySelectorAll<HTMLElement>(".sort-row");
  expect(hosts).toHaveLength(1);
  const host = hosts[0];
  const control = host.querySelector<HTMLElement>(".sort-control");
  if (control === null) throw new Error("no .sort-control inside .sort-row");
  expect(host.firstElementChild).toBe(control);
  expect(root.querySelectorAll(".sort-control")).toHaveLength(1);
  return { host, control };
}

/** The control mounted in root must equal renderSortControl drawn with the expected literal props. */
function expectParity(
  root: HTMLElement,
  expected: { sort: SortKey; order: SortOrder; hidden: readonly SortKey[] },
): void {
  const { control } = mountedSortRow(root);
  const expectedControl = renderSortControl({ ...expected, onChange: () => {} });
  expect(control.outerHTML).toBe(expectedControl.outerHTML);
}

describe("one sort control everywhere, same markup as renderSortControl", () => {
  let root: HTMLElement;

  afterEach(() => {
    root?.remove();
  });

  it("scan tab: Scan page leftmost, the sort control in the sort row on the same toolbar row", () => {
    root = document.createElement("div");
    document.body.append(root);
    const onGraphSort = vi.fn();
    const state: PanelState = { session: { baseUrl: "https://core.invalid" }, status: { kind: "idle" } };
    root.append(renderScanTab(state, handlers({ onGraphSort })));
    const toolbar = root.querySelector(".scan-toolbar");
    if (toolbar === null) throw new Error("no .scan-toolbar");
    expect(toolbar.firstElementChild?.classList.contains("scan-page")).toBe(true);
    expect(toolbar.lastElementChild?.classList.contains("sort-row")).toBe(true);
    expectParity(root, { sort: "relevance", order: "direct", hidden: ["added", "viewed"] });
    const orderSelect = root.querySelector<HTMLSelectElement>(".sort-row .sort-order");
    if (orderSelect === null) throw new Error("no sort order select");
    orderSelect.value = "inverse";
    orderSelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onGraphSort).toHaveBeenCalledWith("relevance", "inverse");
  });

  it("scan tab keeps the stored graph sort in the control", () => {
    root = document.createElement("div");
    document.body.append(root);
    const state: PanelState = {
      session: { baseUrl: "https://core.invalid" },
      status: { kind: "idle" },
      graphSort: "relevance",
      graphSortOrder: "inverse",
    };
    root.append(renderScanTab(state, handlers()));
    expect(root.querySelector<HTMLSelectElement>(".sort-row .sort-order")?.value).toBe("inverse");
    expectParity(root, { sort: "relevance", order: "inverse", hidden: ["added", "viewed"] });
  });

  it("review tab mounts the same control in the shared sort row", () => {
    root = document.createElement("div");
    document.body.append(root);
    renderReview(root, [reviewRow], { onSet: vi.fn(async () => undefined), onSort: vi.fn() }, { sort: "viewed", order: "desc" });
    expectParity(root, { sort: "viewed", order: "inverse", hidden: [] });
  });

  it("courses tab mounts the same control in the shared sort row", () => {
    root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesTabParts(handlers(), { courses: [{ ...course, state: "ready" }], loadFailed: false, serverDown: false, onGenerate: vi.fn() }));
    expectParity(root, { sort: "name", order: "direct", hidden: ["added", "viewed", "relevance"] });
  });

  it("tracks tab mounts the same control in the shared sort row", () => {
    root = document.createElement("div");
    document.body.append(root);
    root.append(
      renderTracksTab({ state: "ready", rows: [trackRow], sort: "name", order: "direct" }, { onOpen: vi.fn(), onNew: vi.fn(), onSort: vi.fn() }),
    );
    // trackRow has no added date or priority, so hiddenTrackSortKeys hides viewed, topic, added and relevance.
    expectParity(root, { sort: "name", order: "direct", hidden: ["viewed", "topic", "added", "relevance"] });
  });

  it("track detail mounts the same control in the shared sort row", () => {
    root = document.createElement("div");
    document.body.append(root);
    root.append(
      renderTrackDetail({ state: "ready", track, trackId: 1, serverDown: false }, {
        onBack: vi.fn(),
        onAddSource: vi.fn(),
        onCreateList: vi.fn(),
        onQuiz: vi.fn(),
        onGenerateCourse: vi.fn(),
        onExamEntry: vi.fn(),
        onDeleteTrack: vi.fn(),
        onSaveGoalDate: vi.fn(),
      }),
    );
    expectParity(root, { sort: "added", order: "direct", hidden: ["name", "topic", "viewed", "relevance"] });
  });
});
