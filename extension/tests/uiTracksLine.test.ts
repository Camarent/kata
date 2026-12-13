import { afterEach, describe, expect, it, vi } from "vitest";
import { renderTracksTab, type TrackRowView } from "../src/ui/panel/tracksTab";
import { TRACKS_CSS } from "../src/ui/panel/tracksCss";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function tabHandlers() {
  return { onOpen: vi.fn(), onNew: vi.fn(), onSort: vi.fn() };
}

describe("tracks tab line", () => {
  it("a track without a progress value shows Not set yet, never a bare Progress label", () => {
    const noProgress: TrackRowView = {
      id: 3,
      name: "Chemistry",
      progress: "",
      progressPercent: null,
      velocity: "",
      tooSlow: false,
    };
    const screen = renderTracksTab(
      { state: "ready", rows: [noProgress], sort: "name" },
      tabHandlers(),
    );
    expect(screen.querySelector(".track-row .name")?.textContent).toBe(
      "Chemistry",
    );
    expect(screen.querySelector(".track-row .progress")?.textContent).toBe(
      "Progress: Not set yet.",
    );
    expect(screen.querySelector(".track-row .bar")).toBeNull();
  });

  it("a track with a progress value shows the label and the value", () => {
    const withProgress: TrackRowView = {
      id: 1,
      name: "Algebra",
      progress: "40%",
      progressPercent: 40,
      velocity: "",
      tooSlow: false,
    };
    const screen = renderTracksTab(
      { state: "ready", rows: [withProgress], sort: "name" },
      tabHandlers(),
    );
    expect(screen.querySelector(".track-row .progress")?.textContent).toBe(
      "Progress: 40%",
    );
  });

  it("TRACKS_CSS carries no hex colour", () => {
    expect(TRACKS_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
