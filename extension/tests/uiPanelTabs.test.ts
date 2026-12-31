// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel } from "../src/sidepanel";
import { REVIEW_TEXT, SCAN_RESULTS_TEXT } from "../src/ui/strings";

const session = { baseUrl: "http://localhost:8000", token: "t" };
const READY_COURSE = { id: 7, title: "Linear algebra", version: 2, state: "ready", error: null, created_at: "2026-11-01T10:00:00Z" };
const LIST = { id: 3, name: "Reading", item_count: 1 };
const CONCEPT_ROW = { conceptId: 1, label: "Eigenvalue", state: "new", evidence: "" };

function handlers() {
  return {
    onTab: vi.fn(),
    onReview: vi.fn(async () => {}),
    onOpenCourse: vi.fn(async () => {}),
    onOpenList: vi.fn(),
    onNewList: vi.fn(),
    onOpenGenerate: vi.fn(),
    onCheckCourseAgain: vi.fn(),
    onSortCourses: vi.fn(),
    onSetConcept: vi.fn(),
    onReviewSort: vi.fn(),
    onReviewQuiz: vi.fn(),
    onSortTracks: vi.fn(),
    onNewTrack: vi.fn(),
    onOpenTrack: vi.fn(),
  };
}

/** A signed-in panel on tab with one course and one list; extra fields are merged in. */
function signedIn(extra) {
  return {
    session,
    status: { kind: "idle" },
    link: { serverUp: true },
    tab: "tracks",
    tracks: { state: "ready", rows: [], sort: "name" },
    courses: [READY_COURSE],
    lists: [LIST],
    ...extra,
  };
}

/** Draws the panel, then waits until the Preact-mounted tab bar is in place (its parts mount on the next tick). */
async function drawPanel(root, state) {
  renderPanel(root, state, handlers());
  await vi.waitFor(() => expect(root.querySelector("wa-tab")).not.toBeNull());
}

/** Tab labels of the tab bar, in bar order. */
function tabLabels(root) {
  return [...root.querySelectorAll("wa-tab")].map((tab) => tab.textContent);
}

describe("panel tabs: This page, Goals, Library", () => {
  let root;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("tab bar shows Today, This page, Goals and Library in that order, with no Courses tab", async () => {
    await drawPanel(root, signedIn({}));
    expect(tabLabels(root)).toEqual(["Today", "This page", "Goals", "Library"]);
    expect(SCAN_RESULTS_TEXT.tracks).toBe("Goals");
    expect(SCAN_RESULTS_TEXT.review).toBe("Library");
  });

  it("Goals draws the tracks list and the courses section together, without the lists", async () => {
    await drawPanel(root, signedIn({ tab: "tracks" }));
    await vi.waitFor(() => expect(root.querySelector(".course-list")).not.toBeNull());
    expect(root.querySelector(".course-list")).not.toBeNull();
    expect(root.querySelector(".lists-section")).toBeNull();
  });

  it("an open course page replaces the Goals tracks list and courses section", async () => {
    const coursePage = { title: "Linear algebra", version: 2, concepts: [], conceptsFailed: false };
    await drawPanel(root, signedIn({ tab: "tracks", coursePage }));
    await vi.waitFor(() => expect(root.textContent).toContain("Linear algebra"));
    expect(root.querySelector(".course-list")).toBeNull();
    expect(root.querySelector(".lists-section")).toBeNull();
    expect(root.textContent).toContain("Linear algebra");
  });

  it("Library draws the lists and the concept tree with its search, and no course rows", async () => {
    await drawPanel(root, signedIn({ tab: "review", review: [CONCEPT_ROW] }));
    await vi.waitFor(() => expect(root.querySelector(".review-search")).not.toBeNull());
    expect(root.querySelector(".lists-section")).not.toBeNull();
    expect(root.querySelector(".review-search")).not.toBeNull();
    expect(root.querySelector(".course-list")).toBeNull();
  });

  it("an open list screen replaces the Library lists and concept tree", async () => {
    await drawPanel(root, signedIn({ tab: "review", review: [CONCEPT_ROW], listScreen: { name: "Reading", items: [] } }));
    await vi.waitFor(() => expect(root.textContent).toContain("Reading"));
    expect(root.querySelector(".lists-section")).toBeNull();
    expect(root.querySelector(".review-search")).toBeNull();
    expect(root.textContent).toContain("Reading");
  });

  it("a failed concept tree load still shows Library with the lists and the load-failed line", async () => {
    await drawPanel(root, signedIn({ tab: "review", review: null, reviewFailed: true }));
    await vi.waitFor(() => expect(root.textContent).toContain(REVIEW_TEXT.loadFailed));
    expect(root.querySelector(".lists-section")).not.toBeNull();
    expect(root.textContent).toContain(REVIEW_TEXT.loadFailed);
  });

  it("the jobs line names the scan job This page", async () => {
    await drawPanel(root, signedIn({ tab: "tracks", lastJob: { kind: "scan", outcome: "done" } }));
    // The tab bar always shows This page, so the name is read from the jobs line node only.
    await vi.waitFor(() => expect(root.querySelector(".jobs-line .jobs-name")).not.toBeNull());
    expect(root.querySelector(".jobs-line .jobs-name")?.textContent).toBe("This page");
  });

  it("the jobs line is absent on the This page tab, where the scan job already shows", async () => {
    await drawPanel(root, signedIn({ tab: "scan", lastJob: { kind: "scan", outcome: "done" } }));
    await vi.waitFor(() => expect(tabLabels(root)).toContain("This page"));
    expect(root.querySelector(".jobs-line")).toBeNull();
  });
});
