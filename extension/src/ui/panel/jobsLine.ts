import type { JobEnd, PanelState } from "../../sidepanelState";
import type { PanelHandlers, PanelTab } from "../../types";
import { button, el } from "../dom";
import { SCAN_RESULTS_TEXT, SCAN_STATUS_COPY } from "../strings";

/** Words of the jobs line: the job names, its states and the link that opens the job's screen. */
export const JOBS_LINE_TEXT = {
  quizSource: SCAN_STATUS_COPY.jobs.source,
  running: SCAN_STATUS_COPY.state.scanning,
  done: SCAN_STATUS_COPY.state.done,
  failed: SCAN_STATUS_COPY.state.failed,
  open: SCAN_STATUS_COPY.jobs.open,
} as const;

/** Text between the parts of the jobs line (job, state). */
const JOBS_SEPARATOR = " · ";

/** One job as the jobs line shows it: its name, its state, and the tab whose screen holds it. */
interface JobLine {
  kind: JobEnd["kind"];
  outcome: "running" | "done" | "failed";
  tab: PanelTab;
}

/** Tab each job's screen sits on: a scan on the Scan tab, a quiz-source add on the Tracks tab. */
const JOB_TAB: Record<JobEnd["kind"], PanelTab> = { scan: "scan", "quiz-source": "tracks" };

/**
 * The job the jobs line shows: a running job first, then a failed one still on screen, then the last
 * job that ended ok. Null when no job is running, failed or recently done.
 */
function currentJob(state: PanelState): JobLine | null {
  if (state.scan?.running === true || state.status.kind === "scanning") {
    return { kind: "scan", outcome: "running", tab: JOB_TAB.scan };
  }
  if (state.sourceAddStatus === "reading") {
    return { kind: "quiz-source", outcome: "running", tab: JOB_TAB["quiz-source"] };
  }
  if (state.status.kind === "error" && state.status.reason === "failed") {
    return { kind: "scan", outcome: "failed", tab: JOB_TAB.scan };
  }
  if (state.sourceAddStatus === "failed") {
    return { kind: "quiz-source", outcome: "failed", tab: JOB_TAB["quiz-source"] };
  }
  if (state.lastJob != null) {
    return { kind: state.lastJob.kind, outcome: state.lastJob.outcome, tab: JOB_TAB[state.lastJob.kind] };
  }
  return null;
}

/** Name of a job on the jobs line: the Scan tab label, or the quiz-source word. */
function jobName(kind: JobEnd["kind"]): string {
  return kind === "scan" ? SCAN_RESULTS_TEXT.scan : JOBS_LINE_TEXT.quizSource;
}

/** State word of a job on the jobs line. */
function jobState(outcome: JobLine["outcome"]): string {
  if (outcome === "running") return JOBS_LINE_TEXT.running;
  return outcome === "done" ? JOBS_LINE_TEXT.done : JOBS_LINE_TEXT.failed;
}

/**
 * One status line for the background job the panel runs: the job name, its state (running, done or
 * failed) and an Open link to the job's screen. Drawn only on another tab than the job's screen, where
 * that screen already shows the job. Null when no job is running or recent, or the job's tab is current.
 */
export function renderJobsLine(
  state: PanelState,
  handlers: PanelHandlers,
  currentTab: PanelTab,
): HTMLElement | null {
  const job = currentJob(state);
  if (job === null || job.tab === currentTab) return null;
  const line = el("p", undefined, `jobs-line jobs-${job.outcome}`);
  line.append(el("span", jobName(job.kind), "jobs-name"));
  line.append(document.createTextNode(JOBS_SEPARATOR));
  line.append(el("span", jobState(job.outcome), "jobs-state"));
  line.append(document.createTextNode(JOBS_SEPARATOR));
  line.append(button(JOBS_LINE_TEXT.open, () => void handlers.onTab(job.tab), "jobs-open"));
  return line;
}
