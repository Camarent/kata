// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreOfflineError, CoreTimeoutError } from "../src/coreClient";
import { renderTrackCreate } from "../src/ui/panel/trackCreate";
import { renderTrackDetail, type TrackDetailView } from "../src/ui/panel/trackDetail";
import { renderTracksTab, type TrackRowView } from "../src/ui/panel/tracksTab";
import type { Goal, Track } from "../src/coreClientTypes";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";
import { FIRST_RUN_STORAGE_KEY, loadFirstRun, type FirstRunRecord } from "../src/firstRun";
import type { StorageArea } from "../src/tokenStore";
import { sortTrackRows } from "../src/sidepanelTrackSort";
import { loadTrackList } from "../src/trackSources";
import { renderTracksView, trackDetailView, trackRowView } from "../src/trackViews";
import type { PanelHandlers } from "../src/types";
import { failureMessage } from "../src/ui/failureMessages";

const UNREACHABLE = "Server not reachable.";

const rows: TrackRowView[] = [
  {
    id: 1,
    name: "Algebra",
    progress: "40%",
    progressPercent: 40,
    velocity: "2 concepts a week",
    tooSlow: true,
    added: "2026-01-02",
    priority: 2,
  },
  {
    id: 2,
    name: "Biology",
    progress: "10%",
    progressPercent: 10,
    velocity: "0.5 concepts a week",
    tooSlow: false,
    added: "2026-03-04",
    priority: 1,
  },
];

const track: TrackDetailView = {
  name: "Algebra",
  goal: "Solve quadratics",
  deadline: "2026-12-31",
  progress: "40%",
  progressPercent: 40,
  velocity: "2 concepts a week",
  finishEarly: false,
  tooSlow: false,
  dropReason: null,
  sources: [{ label: "Chapter 3", added: "2026-01-01" }],
};

function tabHandlers() {
  return { onOpen: vi.fn(), onNew: vi.fn(), onSort: vi.fn() };
}

function detailHandlers() {
  return {
    onBack: vi.fn(),
    onAddSource: vi.fn(),
    onCreateList: vi.fn(),
    onSaveGoalDate: vi.fn(),
    onQuiz: vi.fn(),
    onGenerateCourse: vi.fn(),
    onExamEntry: vi.fn(),
  };
}

const datedGoal: Goal = {
  id: 7,
  track_id: 1,
  name: "Solve quadratics",
  deadline: "2027-03-01",
  created_at: "2026-01-01",
  known: 2,
  total: 4,
  progress: 0.5,
  pace: "ok",
  projected_finish: null,
  velocity_per_day: 0.1,
};

/** Fake panel send: records each message; the save replies are not read, the Tracks reload gets an empty page. */
function recordingSend(sent: PanelMessage[], refuse: PanelMessage["type"] | null = null) {
  return <T,>(message: PanelMessage): Promise<T> => {
    sent.push(message);
    if (message.type === refuse) return Promise.reject(new Error("refused"));
    return Promise.resolve((message.type === "panel:tracks" ? { items: [] } : undefined) as T);
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const choose = (select: HTMLSelectElement | null | undefined, value: string) => {
  if (!select) throw new Error("no select");
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
};

describe("tracks tab", () => {
  it("ready: one row per track with progress, the too-slow note and the sort control", () => {
    const handlers = tabHandlers();
    const screen = renderTracksTab({ state: "ready", rows, sort: "name" }, handlers);
    expect(screen.dataset.state).toBe("ready");
    expect(screen.querySelectorAll(".track-row")).toHaveLength(2);
    expect(screen.querySelector(".track-row .name")?.textContent).toBe("Algebra");
    expect(screen.querySelector(".track-row .progress")?.textContent).toBe("Progress: 40%");
    expect(screen.querySelectorAll(".too-slow")).toHaveLength(1);
    expect(screen.querySelector(".too-slow")?.textContent).toBe("Too slow for the deadline.");
    expect(screen.querySelectorAll(".sort-control select")).toHaveLength(2);
    expect(screen.querySelector<HTMLSelectElement>(".sort-key")?.value).toBe("name");
    expect(Array.from(screen.querySelectorAll(".sort-control .sort-key option")).map((o) => o.textContent)).toEqual([
      "Name",
      "Added date",
      "Relevance",
    ]);
  });

  it("ready: each card shows its progress bar and velocity; the too-slow banner only on the slow track", () => {
    const screen = renderTracksTab({ state: "ready", rows, sort: "name" }, tabHandlers());
    const [slow, onTime] = Array.from(screen.querySelectorAll<HTMLElement>(".track-row"));
    expect(slow.querySelector(".bar i")?.getAttribute("style")).toBe("width: 40%;");
    expect(slow.querySelector(".bar")?.getAttribute("aria-label")).toBe("40%");
    expect(slow.querySelector(".velocity")?.textContent).toBe("Velocity: 2 concepts a week");
    expect(slow.querySelector("p.banner.too-slow")?.textContent).toBe("Too slow for the deadline.");
    expect(onTime.querySelector(".bar i")?.getAttribute("style")).toBe("width: 10%;");
    expect(onTime.querySelector(".velocity")?.textContent).toBe("Velocity: 0.5 concepts a week");
    expect(onTime.querySelector(".too-slow")).toBeNull();
  });

  it("ready: a track with no goal shows no bar, no velocity and no banner", () => {
    const noGoal: TrackRowView = { id: 3, name: "Chemistry", progress: "", progressPercent: null, velocity: "", tooSlow: false };
    const screen = renderTracksTab({ state: "ready", rows: [noGoal], sort: "name" }, tabHandlers());
    expect(screen.querySelector(".track-row .bar")).toBeNull();
    expect(screen.querySelector(".track-row .velocity")).toBeNull();
    expect(screen.querySelector(".track-row .too-slow")).toBeNull();
  });

  it("ready: a sort key no row has is hidden; the direction toggle shows inverse when set", () => {
    const bare: TrackRowView[] = [{ id: 1, name: "Algebra", progress: "40%", tooSlow: false }];
    const screen = renderTracksTab({ state: "ready", rows: bare, sort: "name", order: "inverse" }, tabHandlers());
    expect(Array.from(screen.querySelectorAll(".sort-control .sort-key option")).map((o) => o.textContent)).toEqual(["Name"]);
    expect(screen.querySelector(".sort-order")?.getAttribute("data-order")).toBe("inverse");
  });

  it("ready: the direction select calls onSort with the same key and the other direction", () => {
    const handlers = tabHandlers();
    const screen = renderTracksTab({ state: "ready", rows, sort: "name" }, handlers);
    choose(screen.querySelector<HTMLSelectElement>(".sort-order"), "inverse");
    expect(handlers.onSort).toHaveBeenCalledWith("name", "inverse");
  });

  it("ready: Open track calls onOpen with the row id, New track calls onNew", () => {
    const handlers = tabHandlers();
    const screen = renderTracksTab({ state: "ready", rows, sort: "name" }, handlers);
    const opens = screen.querySelectorAll<HTMLButtonElement>(".open-track");
    opens[1]?.click();
    expect(handlers.onOpen).toHaveBeenCalledWith(2);
    screen.querySelector<HTMLButtonElement>(".new-track")?.click();
    expect(handlers.onNew).toHaveBeenCalledOnce();
  });

  it("ready: choosing a sort key in the key select calls onSort with the key", () => {
    const handlers = tabHandlers();
    const screen = renderTracksTab({ state: "ready", rows, sort: "name" }, handlers);
    choose(screen.querySelector<HTMLSelectElement>(".sort-control .sort-key"), "added");
    expect(handlers.onSort).toHaveBeenCalledWith("added", "direct");
  });

  it("empty: shows the empty text and New track, no list", () => {
    const screen = renderTracksTab({ state: "empty", rows: [], sort: "name" }, tabHandlers());
    expect(screen.querySelector(".empty")?.textContent).toBe("You have no tracks yet.");
    expect(screen.querySelector(".track-list")).toBeNull();
    expect(screen.querySelector(".new-track")?.textContent).toBe("New track");
  });

  it("loading: no list and no message, marked busy", () => {
    const screen = renderTracksTab({ state: "loading", rows: [], sort: "name" }, tabHandlers());
    expect(screen.getAttribute("aria-busy")).toBe("true");
    expect(screen.querySelector(".track-list")).toBeNull();
    expect(screen.querySelector(".error")).toBeNull();
  });

  it("error: shows Could not load tracks.", () => {
    const screen = renderTracksTab({ state: "error", rows: [], sort: "name" }, tabHandlers());
    expect(screen.querySelector(".error")?.textContent).toBe("Could not load tracks.");
    expect(screen.querySelector(".track-list")).toBeNull();
  });

  it("offline: shows Server not reachable.", () => {
    const screen = renderTracksTab({ state: "offline", rows: [], sort: "name" }, tabHandlers());
    expect(screen.querySelector(".offline")?.textContent).toBe(UNREACHABLE);
  });
});

describe("track create", () => {
  function fill(form: HTMLFormElement, values: Record<string, string>) {
    for (const [name, value] of Object.entries(values)) {
      const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (input) input.value = value;
    }
  }

  it("form: shows the labelled fields and the Create track and Cancel buttons", () => {
    const form = renderTrackCreate({ state: "form" }, { onCreate: vi.fn(), onCancel: vi.fn() });
    expect(Array.from(form.querySelectorAll("label")).map((l) => l.textContent)).toEqual([
      "Name",
      "Goal",
      "Deadline",
      "Time budget (optional)",
    ]);
    const buttons = Array.from(form.querySelectorAll("button")).map((b) => b.textContent);
    expect(buttons).toEqual(["Create track", "Cancel"]);
  });

  it("submit: sends the trimmed values and the budget as minutes", async () => {
    const onCreate = vi.fn(async () => undefined);
    const form = renderTrackCreate({ state: "form" }, { onCreate, onCancel: vi.fn() });
    document.body.append(form);
    fill(form as HTMLFormElement, { name: " Algebra ", goal: "Quadratics", deadline: "2026-12-31", minutes: "30" });
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate).toHaveBeenCalledWith({
      name: "Algebra",
      goal: "Quadratics",
      deadline: "2026-12-31",
      minutes: 30,
    });
  });

  it("submit: a blank name sends nothing", () => {
    const onCreate = vi.fn(async () => undefined);
    const form = renderTrackCreate({ state: "form" }, { onCreate, onCancel: vi.fn() });
    document.body.append(form);
    fill(form as HTMLFormElement, { name: "", deadline: "2026-12-31" });
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("submit: a blank deadline sends nothing", () => {
    const onCreate = vi.fn(async () => undefined);
    const form = renderTrackCreate({ state: "form" }, { onCreate, onCancel: vi.fn() });
    document.body.append(form);
    fill(form as HTMLFormElement, { name: "Algebra", deadline: "" });
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each(["0", "-1", "1.5", "abc"])("submit: a bad time budget %s sends nothing", (minutes) => {
    const onCreate = vi.fn(async () => undefined);
    const form = renderTrackCreate({ state: "form" }, { onCreate, onCancel: vi.fn() });
    document.body.append(form);
    fill(form as HTMLFormElement, { name: "Algebra", deadline: "2026-12-31", minutes });
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("submit: a failed save shows the unknown table copy", async () => {
    const onCreate = vi.fn(async () => {
      throw new Error("boom");
    });
    const form = renderTrackCreate({ state: "form" }, { onCreate, onCancel: vi.fn() });
    document.body.append(form);
    fill(form as HTMLFormElement, { name: "Algebra", deadline: "2026-12-31" });
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() =>
      expect(form.querySelector(".error")?.textContent).toBe(failureMessage("unknown").message),
    );
  });

  it("submit: an offline or timed-out save shows the network table copy", async () => {
    const onCreate = vi.fn(async () => {
      throw new CoreOfflineError("offline");
    });
    const form = renderTrackCreate({ state: "form" }, { onCreate, onCancel: vi.fn() });
    document.body.append(form);
    fill(form as HTMLFormElement, { name: "Algebra", deadline: "2026-12-31" });
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(form.querySelector(".error")?.textContent).toBe(failureMessage("network").message));
    const timeout = vi.fn(async () => {
      throw new CoreTimeoutError("slow");
    });
    const second = renderTrackCreate({ state: "form" }, { onCreate: timeout, onCancel: vi.fn() });
    document.body.append(second);
    fill(second as HTMLFormElement, { name: "Algebra", deadline: "2026-12-31" });
    second.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(second.querySelector(".error")?.textContent).toBe(failureMessage("network").message));
  });

  it("error state: shows Could not create the track. before any submit", () => {
    const form = renderTrackCreate({ state: "error" }, { onCreate: vi.fn(), onCancel: vi.fn() });
    expect(form.dataset.state).toBe("error");
    expect(form.querySelector(".error")?.textContent).toBe("Could not create the track.");
  });

  it("offline state: shows Server not reachable.", () => {
    const form = renderTrackCreate({ state: "offline" }, { onCreate: vi.fn(), onCancel: vi.fn() });
    expect(form.querySelector(".error")?.textContent).toBe(UNREACHABLE);
  });

  it("track create Cancel calls onCancel", () => {
    const onCancel = vi.fn();
    const form = renderTrackCreate({ state: "form" }, { onCreate: vi.fn(), onCancel });
    const cancel = Array.from(form.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Cancel",
    );
    cancel?.click();
    expect(onCancel).toHaveBeenCalledOnce();
  });
});

describe("track detail", () => {
  it("sources: the Added date sort control orders the list both ways; Last viewed is not offered", async () => {
    const withSources = {
      ...track,
      sources: [
        { label: "B", added: "2026-03-01" },
        { label: "A", added: "2026-01-05" },
      ],
    };
    const screen = renderTrackDetail({ state: "ready", track: withSources, serverDown: false }, detailHandlers());
    const sourceRows = (): (string | undefined)[] =>
      Array.from(screen.querySelectorAll(".sources li")).map((li) => li.textContent?.trim());
    expect(Array.from(screen.querySelectorAll(".sources .sort-key option")).map((o) => o.textContent)).toEqual(["Added date"]);
    expect(sourceRows()).toEqual(["A 2026-01-05", "B 2026-03-01"]);
    choose(screen.querySelector<HTMLSelectElement>(".sources .sort-order"), "inverse");
    await vi.waitFor(() => expect(sourceRows()).toEqual(["B 2026-03-01", "A 2026-01-05"]));
  });

  it("ready: shows the name, goal, deadline, progress, velocity and sources", () => {
    const screen = renderTrackDetail({ state: "ready", track, serverDown: false }, detailHandlers());
    expect(screen.querySelector(".name")?.textContent).toBe("Algebra");
    expect(screen.querySelector(".goal")?.textContent).toBe("Goal: Solve quadratics");
    expect(screen.querySelector(".deadline")?.textContent).toBe("Deadline: 2026-12-31");
    expect(screen.querySelector(".progress")?.textContent).toBe("Progress: 40%");
    expect(screen.querySelector(".bar i")?.getAttribute("style")).toBe("width: 40%;");
    expect(screen.querySelector(".velocity")?.textContent).toBe("Velocity: 2 concepts a week");
    expect(screen.querySelectorAll(".sources li")).toHaveLength(1);
    expect(screen.querySelector(".sources li .added")?.textContent).toBe("2026-01-01");
    expect(screen.querySelector(".too-slow")).toBeNull();
    expect(screen.querySelector(".finish-early")).toBeNull();
    expect(screen.querySelector(".drop-reason")).toBeNull();
  });

  it("ready: the action buttons are in the prototype order", () => {
    const screen = renderTrackDetail({ state: "ready", track, serverDown: false }, detailHandlers());
    expect(Array.from(screen.querySelectorAll(".actions button")).map((b) => b.textContent)).toEqual([
      "Add source",
      "Create list from missing concepts",
      "Quiz this track",
      "Generate course",
      "Enter exam results",
      "Back",
    ]);
  });

  it("ready with an empty goal: the goal shows Not set yet. and the Create list button is disabled", () => {
    const handlers = detailHandlers();
    const screen = renderTrackDetail({ state: "ready", track: { ...track, goal: "", progressPercent: null, progress: "", velocity: "" }, serverDown: false }, handlers);
    expect(screen.querySelector(".goal")?.textContent).toBe("Goal: Not set yet.");
    expect(screen.querySelector(".bar")).toBeNull();
    expect(screen.querySelector<HTMLButtonElement>(".create-list")?.disabled).toBe(true);
  });

  it("ready: Generate course and Create list call their handlers", () => {
    const handlers = detailHandlers();
    const screen = renderTrackDetail({ state: "ready", track, serverDown: false }, handlers);
    screen.querySelector<HTMLButtonElement>(".generate-course")?.click();
    screen.querySelector<HTMLButtonElement>(".create-list")?.click();
    expect(handlers.onGenerateCourse).toHaveBeenCalledOnce();
    expect(handlers.onCreateList).toHaveBeenCalledOnce();
  });

  it("ready: the too-slow banner shows only when the track is too slow", () => {
    const slow = renderTrackDetail({ state: "ready", track: { ...track, tooSlow: true }, serverDown: false }, detailHandlers());
    expect(slow.querySelector(".banner.too-slow")?.textContent).toBe("Too slow for the deadline.");
    const fine = renderTrackDetail({ state: "ready", track, serverDown: false }, detailHandlers());
    expect(fine.querySelector(".banner.too-slow")).toBeNull();
  });

  it("ready: shows the finish-early, too-slow and drop-reason notes when set", () => {
    const screen = renderTrackDetail(
      {
        state: "ready",
        serverDown: false,
        track: {
          ...track,
          finishEarly: true,
          tooSlow: true,
          dropReason: "a new source added concepts",
        },
      },
      detailHandlers(),
    );
    expect(screen.querySelector(".finish-early")?.textContent).toBe(
      "Finish date: 3 weeks earlier than planned.",
    );
    expect(screen.querySelector(".too-slow")?.textContent).toBe("Too slow for the deadline.");
    expect(screen.querySelector(".drop-reason")?.textContent).toBe(
      "Progress dropped because a new source added concepts.",
    );
  });

  it("ready with no sources: shows This track has no sources yet.", () => {
    const screen = renderTrackDetail(
      { state: "ready", track: { ...track, sources: [] }, serverDown: false },
      detailHandlers(),
    );
    expect(screen.querySelector(".sources .empty")?.textContent).toBe("This track has no sources yet.");
  });

  it("empty and loading: no track body", () => {
    const empty = renderTrackDetail({ state: "empty", track: null, serverDown: false }, detailHandlers());
    expect(empty.querySelector(".name")).toBeNull();
    const loading = renderTrackDetail({ state: "loading", track: null, serverDown: false }, detailHandlers());
    expect(loading.getAttribute("aria-busy")).toBe("true");
    expect(loading.querySelector(".name")).toBeNull();
  });

  it("error: shows Could not load the track.", () => {
    const screen = renderTrackDetail({ state: "error", track: null, serverDown: false }, detailHandlers());
    expect(screen.querySelector(".error")?.textContent).toBe("Could not load the track.");
  });

  it("track detail offline: shows Server not reachable.", () => {
    const screen = renderTrackDetail({ state: "offline", track: null, serverDown: false }, detailHandlers());
    expect(screen.querySelector(".offline")?.textContent).toBe(UNREACHABLE);
  });

  it("Back, Add source and Quiz call their handlers", () => {
    const handlers = detailHandlers();
    const screen = renderTrackDetail({ state: "ready", track, serverDown: false }, handlers);
    screen.querySelector<HTMLButtonElement>(".back")?.click();
    screen.querySelector<HTMLButtonElement>(".add-source")?.click();
    screen.querySelector<HTMLButtonElement>(".quiz")?.click();
    expect(handlers.onBack).toHaveBeenCalledOnce();
    expect(handlers.onAddSource).toHaveBeenCalledOnce();
    expect(handlers.onQuiz).toHaveBeenCalledOnce();
  });

  it("Enter exam results calls its handler; the actions read Add source, Create list, Quiz, Generate course, Enter exam results, Back", () => {
    const handlers = detailHandlers();
    const screen = renderTrackDetail({ state: "ready", track, serverDown: false }, handlers);
    screen.querySelector<HTMLButtonElement>(".open-exam-entry")?.click();
    expect(handlers.onExamEntry).toHaveBeenCalledOnce();
    const labels = Array.from(screen.querySelectorAll<HTMLButtonElement>(".actions button")).map((b) => b.textContent);
    expect(labels).toEqual([
      "Add source",
      "Create list from missing concepts",
      "Quiz this track",
      "Generate course",
      "Enter exam results",
      "Back",
    ]);
  });

  it("server up: Quiz is enabled and shows no server-down reason", () => {
    const screen = renderTrackDetail({ state: "ready", track, serverDown: false }, detailHandlers());
    expect(screen.querySelector<HTMLButtonElement>(".quiz")?.disabled).toBe(false);
    expect(screen.querySelector(".server-down")).toBeNull();
  });

  it("server down: Quiz is disabled with the server-down reason, Back and Add source stay on", () => {
    const handlers = detailHandlers();
    const screen = renderTrackDetail({ state: "ready", track, serverDown: true }, handlers);
    expect(screen.querySelector<HTMLButtonElement>(".quiz")?.disabled).toBe(true);
    expect(screen.querySelector(".server-down")?.textContent).toBe("Server down. Quiz is off.");
    expect(screen.querySelector<HTMLButtonElement>(".back")?.disabled).toBe(false);
    expect(screen.querySelector<HTMLButtonElement>(".add-source")?.disabled).toBe(false);
  });
});

describe("goal date", () => {
  it("the Goal date field starts at the track's date; Save goal date sends the typed date", () => {
    const handlers = detailHandlers();
    const screen = renderTrackDetail({ state: "ready", track, serverDown: false }, handlers);
    const field = screen.querySelector<HTMLInputElement>(".goal-date input[type=date]");
    expect(screen.querySelector(".goal-date label")?.textContent).toBe("Goal date");
    expect(field?.value).toBe("2026-12-31");
    if (!field) throw new Error("no goal date field");
    field.value = "2027-03-01";
    screen.querySelector<HTMLButtonElement>(".save-goal-date")?.click();
    expect(handlers.onSaveGoalDate).toHaveBeenCalledWith("2027-03-01");
  });

  it("an emptied Goal date field saves an empty date", () => {
    const handlers = detailHandlers();
    const screen = renderTrackDetail({ state: "ready", track, serverDown: false }, handlers);
    const field = screen.querySelector<HTMLInputElement>(".goal-date input[type=date]");
    if (!field) throw new Error("no goal date field");
    field.value = "";
    screen.querySelector<HTMLButtonElement>(".save-goal-date")?.click();
    expect(handlers.onSaveGoalDate).toHaveBeenCalledWith("");
  });

  it("a refused save shows the error line and keeps the typed date", () => {
    const screen = renderTrackDetail(
      { state: "ready", track, serverDown: false, goalDateError: true, goalDateDraft: "2027-05-05" },
      detailHandlers(),
    );
    expect(screen.querySelector(".goal-date .error")?.textContent).toBe("Could not save the goal date. Try again.");
    expect(screen.querySelector<HTMLInputElement>(".goal-date input[type=date]")?.value).toBe("2027-05-05");
  });

  it("Save on a goal sends setGoalDeadline; an emptied date sends null", async () => {
    const sent: PanelMessage[] = [];
    const state = {
      trackScreen: { kind: "detail", trackId: 1 },
      trackGoalIds: { 1: 7 },
      trackViews: { 1: trackDetailView(track, datedGoal) },
    } as unknown as PanelState;
    const handlers = trackHandlers({ state, send: recordingSend(sent), draw: vi.fn(), openCourseGenerate: vi.fn() });
    handlers.trackDetail.onSaveGoalDate("2027-03-01");
    handlers.trackDetail.onSaveGoalDate("");
    await vi.waitFor(() => expect(sent.filter((m) => m.type === "panel:setGoalDeadline")).toHaveLength(2));
    expect(sent).toContainEqual({ type: "panel:setGoalDeadline", trackId: 1, goalId: 7, deadline: "2027-03-01" });
    expect(sent).toContainEqual({ type: "panel:setGoalDeadline", trackId: 1, goalId: 7, deadline: null });
  });

  it("Save on a track without a goal creates the goal with the track name; an emptied date creates nothing", async () => {
    const sent: PanelMessage[] = [];
    const state = {
      trackScreen: { kind: "detail", trackId: 1 },
      trackGoalIds: {},
      trackViews: { 1: trackDetailView(track) },
    } as unknown as PanelState;
    const handlers = trackHandlers({ state, send: recordingSend(sent), draw: vi.fn(), openCourseGenerate: vi.fn() });
    handlers.trackDetail.onSaveGoalDate("");
    expect(sent.filter((m) => m.type === "panel:createGoal")).toEqual([]);
    handlers.trackDetail.onSaveGoalDate("2027-03-01");
    await vi.waitFor(() => expect(sent.filter((m) => m.type === "panel:createGoal")).toHaveLength(1));
    expect(sent).toContainEqual({
      type: "panel:createGoal",
      trackId: 1,
      input: { name: "Algebra", deadline: "2027-03-01" },
    });
  });

  it("a refused save keeps the typed date in the panel state and shows it on the detail", async () => {
    const sent: PanelMessage[] = [];
    const state = {
      trackScreen: { kind: "detail", trackId: 1 },
      trackGoalIds: { 1: 7 },
      trackViews: { 1: trackDetailView(track, datedGoal) },
    } as unknown as PanelState;
    const draw = vi.fn();
    const handlers = trackHandlers({
      state,
      send: recordingSend(sent, "panel:setGoalDeadline"),
      draw,
      openCourseGenerate: vi.fn(),
    });
    handlers.trackDetail.onSaveGoalDate("2027-05-05");
    await vi.waitFor(() => expect(state.goalDateFailed).toEqual({ trackId: 1, deadline: "2027-05-05" }));
    expect(draw).toHaveBeenCalled();
    const screen = renderTracksView(state, { trackDetail: detailHandlers() } as unknown as PanelHandlers);
    expect(screen.querySelector(".goal-date .error")?.textContent).toBe("Could not save the goal date. Try again.");
    expect(screen.querySelector<HTMLInputElement>(".goal-date input[type=date]")?.value).toBe("2027-05-05");
  });

  it("an emptied date on a track without a goal clears an earlier refused save's error line", () => {
    const sent: PanelMessage[] = [];
    const state = {
      trackScreen: { kind: "detail", trackId: 1 },
      trackViews: { 1: trackDetailView(track) },
      goalDateFailed: { trackId: 1, deadline: "2027-05-05" },
    } as unknown as PanelState;
    const draw = vi.fn();
    const handlers = trackHandlers({ state, send: recordingSend(sent), draw, openCourseGenerate: vi.fn() });
    handlers.trackDetail.onSaveGoalDate("");
    expect(state.goalDateFailed).toBeUndefined();
    expect(draw).toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});

describe("goal pace", () => {
  it("a dated goal with concepts and progress shows Ahead, On track or Behind from its pace", () => {
    const words = (pace: string) => trackDetailView(track, { ...datedGoal, pace }).paceText;
    expect(words("fast")).toBe("Ahead");
    expect(words("ok")).toBe("On track");
    expect(words("slow")).toBe("Behind");
    expect(trackRowView({ id: 1, name: "Algebra", deadline: null, created_at: "2026-01-01", priority: 1 } as Track, { ...datedGoal, pace: "slow" }).paceText).toBe("Behind");
  });

  it("no pace words without a date, without concepts or without progress", () => {
    expect(trackDetailView(track, { ...datedGoal, deadline: null, pace: "slow" }).paceText).toBeUndefined();
    expect(trackDetailView(track, { ...datedGoal, total: 0, pace: "slow" }).paceText).toBeUndefined();
    expect(trackDetailView(track, { ...datedGoal, progress: 0, pace: "slow" }).paceText).toBeUndefined();
    expect(trackDetailView(track).paceText).toBeUndefined();
  });

  it("the Goals tab list shows the pace words of a dated goal", () => {
    const row = trackRowView({ id: 1, name: "Algebra", deadline: null, created_at: "2026-01-01", priority: 1 } as Track, {
      ...datedGoal,
      pace: "slow",
    });
    const state = { tracks: { state: "ready", rows: [row], sort: "name" } } as unknown as PanelState;
    const screen = renderTracksView(state, {} as PanelHandlers);
    expect(screen.querySelector(".track-row .pace")?.textContent).toBe("Behind");
  });

  it("ready detail shows the pace line when the goal has one", () => {
    const screen = renderTrackDetail({ state: "ready", track: trackDetailView(track, datedGoal), serverDown: false }, detailHandlers());
    expect(screen.querySelector(".pace")?.textContent).toBe("On track");
  });
});

describe("sortTrackRows", () => {
  const sortRows: TrackRowView[] = [
    { id: 1, name: "Biology", progress: "10%", tooSlow: false, added: "2026-03-04", priority: 1 },
    { id: 2, name: "Algebra", progress: "40%", tooSlow: true, added: "2026-01-02", priority: 3 },
    { id: 3, name: "Chemistry", progress: "5%", tooSlow: false, added: "2026-02-01", priority: 2 },
  ];
  const ids = (rowsOut: TrackRowView[]) => rowsOut.map((row) => row.id);

  it("name: direct is ascending by name, inverse is descending", () => {
    expect(ids(sortTrackRows(sortRows, "name"))).toEqual([2, 1, 3]);
    expect(ids(sortTrackRows(sortRows, "name", "inverse"))).toEqual([3, 1, 2]);
  });

  it("added: direct is ascending by the core created date, inverse is descending", () => {
    expect(ids(sortTrackRows(sortRows, "added"))).toEqual([2, 3, 1]);
    expect(ids(sortTrackRows(sortRows, "added", "inverse"))).toEqual([1, 3, 2]);
  });

  it("relevance: direct is ascending by priority, inverse is descending", () => {
    expect(ids(sortTrackRows(sortRows, "relevance"))).toEqual([1, 3, 2]);
    expect(ids(sortTrackRows(sortRows, "relevance", "inverse"))).toEqual([2, 3, 1]);
  });

  it("viewed has no core field and keeps the core order", () => {
    expect(ids(sortTrackRows(sortRows, "viewed"))).toEqual([1, 2, 3]);
  });

  it("an empty list stays empty for every key and order", () => {
    expect(sortTrackRows([], "name")).toEqual([]);
    expect(sortTrackRows([], "added", "inverse")).toEqual([]);
    expect(sortTrackRows([], "relevance", "direct")).toEqual([]);
  });

  it("a row missing added or priority keeps its place at the end of the direct order", () => {
    const partial: TrackRowView[] = [
      { id: 1, name: "Biology", progress: "10%", tooSlow: false, priority: 1 },
      { id: 2, name: "Algebra", progress: "40%", tooSlow: true, added: "2026-01-02" },
      { id: 3, name: "Chemistry", progress: "5%", tooSlow: false, added: "2026-02-01", priority: 2 },
    ];
    expect(ids(sortTrackRows(partial, "added"))).toEqual([2, 3, 1]);
    expect(ids(sortTrackRows(partial, "relevance"))).toEqual([1, 3, 2]);
    expect(ids(sortTrackRows(partial, "added", "inverse"))).toEqual([1, 3, 2]);
  });

  it("does not change the rows it is given", () => {
    const copy = [...sortRows];
    sortTrackRows(sortRows, "name", "inverse");
    expect(sortRows).toEqual(copy);
  });
});

/** In-memory local storage: a real StorageArea with no browser behind it. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea {
  const values = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(key: string): Promise<Record<string, unknown>> {
      return values.has(key) ? { [key]: values.get(key) } : {};
    },
    async set(items: Record<string, unknown>): Promise<void> {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    async remove(key: string): Promise<void> {
      values.delete(key);
    },
  };
}

describe("track create through trackHandlers", () => {
  it("stores the goal step when the create form is saved with a date", async () => {
    // Arrange
    const emptyRecord: FirstRunRecord = {
      steps: { goal: false, model: false, firstPage: false },
      skipped: false,
    };
    const area = memoryArea({ [FIRST_RUN_STORAGE_KEY]: emptyRecord });
    const createdTrack: Track = {
      id: 7,
      name: "Algebra",
      deadline: "",
      priority: 0,
      status: "active",
      items: [],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    const send = <T,>(message: PanelMessage): Promise<T> => {
      if (message.type === "panel:createTrack") return Promise.resolve(createdTrack as T);
      return Promise.resolve((message.type === "panel:tracks" ? { items: [] } : undefined) as T);
    };
    const state = { trackScreen: { kind: "create" }, firstRun: emptyRecord } as unknown as PanelState;
    const handlers = trackHandlers({ state, send, draw: vi.fn(), openCourseGenerate: vi.fn(), area });

    // Act
    await handlers.trackCreate.onCreate({ name: "Algebra", goal: "", deadline: "2027-03-01" });

    // Assert
    expect((await loadFirstRun(area))?.steps.goal).toBe(true);
  });
});

describe("loadTrackList goal reads", () => {
  function trackOf(id: number): Track {
    return {
      id,
      name: `Track ${id}`,
      deadline: "2026-06-01",
      priority: id,
      status: "active",
      items: [],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
  }

  function goalOf(trackId: number): Goal {
    return {
      id: trackId * 10,
      track_id: trackId,
      name: `Goal ${trackId}`,
      deadline: null,
      created_at: "2026-01-01T00:00:00Z",
      known: 1,
      total: 2,
      progress: 0.5,
      velocity_per_day: 0,
      pace: "ok",
      projected_finish: null,
    };
  }

  it("reads the goals of all tracks in one batch; a refused batch leaves every track without a goal", async () => {
    const goalCalls: number[][] = [];
    const send = vi.fn(async <T>(message: PanelMessage): Promise<T> => {
      if (message.type === "panel:tracks") {
        return {
          items: [trackOf(1), trackOf(2), trackOf(3)],
          next_before_id: null,
        } as T;
      }
      if (message.type === "panel:trackGoals") {
        goalCalls.push(message.trackIds);
        throw new CoreOfflineError("refused");
      }
      throw new Error(`unexpected ${message.type}`);
    });
    const state = {
      tracks: undefined,
      trackViews: undefined,
      trackGoalIds: undefined,
    } as unknown as PanelState;
    const draw = vi.fn();
    await loadTrackList(state, send, draw);
    expect(goalCalls).toEqual([[1, 2, 3]]);
    expect(state.trackGoalIds).toEqual({});
    expect(state.trackViews?.[2]?.goal).toBe("");
    expect(state.trackViews?.[1]?.goal).toBe("");
    expect(state.trackViews?.[3]?.goal).toBe("");
    expect(state.tracks?.state).toBe("ready");
  });

  it("each card shows its goal name and deadline line; a track with no goal shows none", async () => {
    const send = vi.fn(async <T>(message: PanelMessage): Promise<T> => {
      if (message.type === "panel:tracks") {
        return { items: [trackOf(1), trackOf(2), trackOf(3)], next_before_id: null } as T;
      }
      if (message.type !== "panel:trackGoals") throw new Error(`unexpected ${message.type}`);
      return { 1: [{ ...goalOf(1), deadline: "2027-03-31" }], 2: [goalOf(2)], 3: [] } as T;
    });
    const state = {} as unknown as PanelState;
    await loadTrackList(state, send, vi.fn());
    const screen = renderTracksTab({ state: "ready", rows: state.tracks?.rows ?? [], sort: "name" }, tabHandlers());
    expect(
      Array.from(screen.querySelectorAll(".track-row"), (row) => row.querySelector(".goal-line")?.textContent ?? null),
    ).toEqual(["Goal 1 - 2027-03-31", "Goal 2", null]);
  });
});
