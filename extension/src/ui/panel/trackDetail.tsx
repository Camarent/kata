import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { askConfirm } from "../confirm";
import { mountPreactRoot } from "../jsx/mount";
import {
  COURSE_GENERATE_TEXT,
  GOAL_DATE_COPY,
  PIN_TEXT,
  QUIZ_RUN_TEXT,
  SIGNIN_TEXT,
  TRACK_DELETE_TEXT,
  TRACK_DETAIL_TEXT,
} from "../strings";
import { SortControl, type SortOrder } from "../sortControl";
import { deferCommit, type DeferredCommit } from "../undo";
import type { TrackScreenState } from "./tracksTab";

// The sort labels of TRACK_DETAIL_TEXT are not used on this screen.
const {
  title: TITLE,
  goal: GOAL_LABEL,
  deadline: DEADLINE_LABEL,
  progress: PROGRESS_LABEL,
  velocity: VELOCITY_LABEL,
  finishEarly: FINISH_EARLY,
  tooSlow: TOO_SLOW,
  dropReason: DROP_REASON,
  sources: SOURCES,
  addSource: ADD_SOURCE,
  createList: CREATE_LIST,
  quiz: QUIZ,
  generateCourse: GENERATE_COURSE,
  examEntry: EXAM_ENTRY,
  back: BACK,
  noSources: NO_SOURCES,
  loadFailed: LOAD_FAILED,
  notSet: NOT_SET,
} = TRACK_DETAIL_TEXT;
const UNREACHABLE = SIGNIN_TEXT.unreachable;
const QUIZ_OFF = QUIZ_RUN_TEXT.offline;
// The same server-down line the course generate form shows.
const GENERATE_SERVER_DOWN = COURSE_GENERATE_TEXT.serverDown;

/** A fact's value, or the "not set" placeholder when the core sent no text for it. */
function factValue(value: string): string {
  return value.trim() === "" ? NOT_SET : value;
}

/** The track as the detail screen shows it. Progress and velocity are display text from the core. */
export interface TrackDetailView {
  name: string;
  goal: string;
  deadline: string;
  progress: string;
  /** Progress as a whole percentage for the bar; null when the track has no goal to measure. */
  progressPercent: number | null;
  velocity: string;
  /** The pace in words (ahead, on track or behind) of a dated goal with progress; unset otherwise. */
  paceText?: string;
  finishEarly: boolean;
  tooSlow: boolean;
  /** Why progress dropped after a source was added; null when it did not drop. */
  dropReason: string | null;
  sources: TrackSourceRow[];
}

/** One source of the track's first goal: its label and the date it was added (YYYY-MM-DD). */
interface TrackSourceRow {
  label: string;
  added: string;
}

/** Props of the detail screen: its state and the track (ready only). */
interface TrackDetailProps {
  state: TrackScreenState;
  /** The id of the track this screen shows; the delete button passes it to onDeleteTrack. */
  trackId: number;
  track: TrackDetailView | null;
  /** True while the server is down: Quiz is disabled and says why. */
  serverDown: boolean;
  /** True when the track's goal is known: Generate course plans that goal's path and is off without one. */
  hasGoal?: boolean;
  /** The line Generate course shows after a refusal or a lost core; absent when none. */
  generateNotice?: string | undefined;
  /** True when the last delete of this track was refused: the delete area shows its error line. */
  deleteFailed?: boolean;
  /** True when the last goal date save was refused: the goal date area shows its error line. */
  goalDateError?: boolean;
  /** The date typed when the last goal date save was refused; the field shows it instead of the track's date. */
  goalDateDraft?: string | undefined;
}

/** Handlers of the detail screen: go back, add a source, save the goal date, start a quiz, enter exam results, delete the track. */
export interface TrackDetailHandlers {
  onBack: () => void;
  onAddSource: () => void;
  /** Saves the typed goal date (YYYY-MM-DD, or "" when cleared); the panel sets the goal's date or creates the goal. */
  onSaveGoalDate: (deadline: string) => void;
  /** Create list from missing concepts: makes one list on the track's goal; the button is disabled without a goal. */
  onCreateList: () => void;
  onQuiz: () => void;
  /** Generate course: plans the path of the track's goal and opens its outline; off without a goal or with the server down. */
  onGenerateCourse: () => void;
  onExamEntry: () => void;
  /**
   * Runs only after the delete is confirmed and its undo window passed: the track with this id is deleted.
   * The id is the one the screen showed when Delete was pressed, not the screen open when the window ends.
   */
  onDeleteTrack: (trackId: number) => void;
}

/** Undo window of the delete-track screen in milliseconds, before the delete is committed: the delete-list window. */
const TRACK_DELETE_UNDO_WINDOW_MS = 3000;

/**
 * Delete track: a Delete button asks for confirmation inline, then offers one Undo for the undo window
 * before onDelete runs. Only one delete is pending at a time.
 */
function TrackDelete({ error, onDelete }: { error: boolean; onDelete: () => void }): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const pending = useRef<DeferredCommit | null>(null);
  // True while a confirm box is open: a second Delete click must not open another one.
  const confirming = useRef(false);

  const request = async (): Promise<void> => {
    const area = host.current;
    if (area === null || confirming.current || pending.current?.pending) return;
    confirming.current = true;
    let ok: boolean;
    try {
      ok = await askConfirm(area, {
        message: TRACK_DELETE_TEXT.question,
        confirmLabel: TRACK_DELETE_TEXT.delete,
        cancelLabel: TRACK_DELETE_TEXT.cancel,
      });
    } finally {
      confirming.current = false;
    }
    if (!ok) return;
    pending.current = deferCommit(
      () => {
        setUndoOpen(false);
        onDelete();
      },
      TRACK_DELETE_UNDO_WINDOW_MS,
    );
    setUndoOpen(true);
  };

  return (
    <div class="track-delete" ref={host}>
      {error && <p class="error">{TRACK_DELETE_TEXT.error}</p>}
      <wa-button class="btn delete-track" type="button" onClick={() => void request()}>
        {TRACK_DELETE_TEXT.delete}
      </wa-button>
      {undoOpen && (
        <wa-button
          class="btn undo"
          type="button"
          onClick={() => {
            if (pending.current?.undo()) setUndoOpen(false);
          }}
        >
          {PIN_TEXT.undo}
        </wa-button>
      )}
    </div>
  );
}

/** The track's facts in one wa-card: name, goal, deadline, progress bar, velocity and the notes. */
function TrackFacts({ track }: { track: TrackDetailView }): JSX.Element {
  return (
    <wa-card>
      <h3 class="name">{track.name}</h3>
      <p class="goal">{`${GOAL_LABEL}: ${factValue(track.goal)}`}</p>
      <p class="deadline">{`${DEADLINE_LABEL}: ${track.deadline}`}</p>
      <p class="progress">{`${PROGRESS_LABEL}: ${factValue(track.progress)}`}</p>
      {track.progressPercent !== null && (
        <div class="bar" role="img" aria-label={track.progress}>
          <i style={`width: ${track.progressPercent}%`} />
        </div>
      )}
      <p class="velocity">{`${VELOCITY_LABEL}: ${factValue(track.velocity)}`}</p>
      {track.paceText !== undefined && <p class="pace">{track.paceText}</p>}
      {track.finishEarly && <p class="finish-early">{FINISH_EARLY}</p>}
      {track.tooSlow && <p class="banner warn too-slow">{TOO_SLOW}</p>}
      {track.dropReason !== null && <p class="banner warn drop-reason">{DROP_REASON}</p>}
    </wa-card>
  );
}

/** Sources in added-date order: oldest first when direct, newest first when inverse. Dates are YYYY-MM-DD. */
function sortSourcesByAdded(sources: readonly TrackSourceRow[], order: SortOrder): TrackSourceRow[] {
  const oldestFirst = [...sources].sort((a, b) => a.added.localeCompare(b.added));
  return order === "direct" ? oldestFirst : oldestFirst.reverse();
}

/** Sources box: the heading, the added-date sort control, then the source list or the no-sources text. */
function Sources({ sources }: { sources: TrackSourceRow[] }): JSX.Element {
  const [order, setOrder] = useState<SortOrder>("direct");
  return (
    <div class="sources">
      <h3>{SOURCES}</h3>
      {sources.length === 0 ? (
        <p class="empty">{NO_SOURCES}</p>
      ) : (
        <>
          <div class="sort-row">
            <SortControl
              sort="added"
              order={order}
              hidden={["name", "topic", "viewed", "relevance"]}
              onChange={(_key, next) => setOrder(next)}
            />
          </div>
          <ul>
            {sortSourcesByAdded(sources, order).map((source, index) => (
              <li key={index}>
                {source.label} <span class="added">{source.added}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * Goal date field: a date input that starts at the track's date, or at the typed date after a refused save,
 * then its save button and the error line. An emptied field saves "".
 */
function GoalDate({
  deadline,
  draft,
  error,
  onSave,
}: {
  deadline: string;
  draft: string | undefined;
  error: boolean;
  onSave: (value: string) => void;
}): JSX.Element {
  // Uncontrolled: the save reads the field as it is at the click, not as of the last render.
  const field = useRef<HTMLInputElement>(null);
  return (
    <div class="goal-date">
      <label>
        {GOAL_DATE_COPY.label}
        <input type="date" name="goalDate" ref={field} defaultValue={draft ?? deadline} />
      </label>
      {error && <p class="error">{GOAL_DATE_COPY.error}</p>}
      <button
        type="button"
        class="btn save-goal-date"
        onClick={() => {
          if (field.current !== null) onSave(field.current.value);
        }}
      >
        {GOAL_DATE_COPY.save}
      </button>
    </div>
  );
}

type TrackDetailViewProps = TrackDetailProps & { readonly handlers: TrackDetailHandlers };

/** Track detail markup: the state message or the track facts, goal date and sources, then the action buttons and Delete track. */
function TrackDetail({
  state,
  trackId,
  track,
  serverDown,
  hasGoal,
  generateNotice,
  deleteFailed,
  goalDateError,
  goalDateDraft,
  handlers,
}: TrackDetailViewProps): JSX.Element {
  let body: JSX.Element = <></>;
  if (state === "error") {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (state === "offline") {
    body = <p class="offline">{UNREACHABLE}</p>;
  } else if (track !== null && state !== "loading") {
    body = (
      <>
        <TrackFacts track={track} />
        <GoalDate
          deadline={track.deadline}
          draft={goalDateDraft}
          error={goalDateError === true}
          onSave={(value) => handlers.onSaveGoalDate(value)}
        />
        <Sources sources={track.sources} />
      </>
    );
  }
  return (
    <section class="track-detail" data-state={state} aria-busy={state === "loading" ? "true" : undefined}>
      <h2>{TITLE}</h2>
      {body}
      {serverDown && <p class="server-down">{QUIZ_OFF}</p>}
      <div class="actions">
        <button type="button" class="btn add-source" onClick={() => handlers.onAddSource()}>
          {ADD_SOURCE}
        </button>
        <button
          type="button"
          class="btn create-list"
          disabled={track !== null && track.progressPercent === null}
          onClick={() => handlers.onCreateList()}
        >
          {CREATE_LIST}
        </button>
        <button type="button" class="btn quiz" disabled={serverDown} onClick={() => handlers.onQuiz()}>
          {QUIZ}
        </button>
        {serverDown && <p class="server-down generate-server-down">{GENERATE_SERVER_DOWN}</p>}
        {generateNotice !== undefined && <p class="error generate-notice">{generateNotice}</p>}
        <button
          type="button"
          class="btn generate-course"
          disabled={hasGoal !== true || serverDown}
          onClick={() => handlers.onGenerateCourse()}
        >
          {GENERATE_COURSE}
        </button>
        <button type="button" class="btn open-exam-entry" onClick={() => handlers.onExamEntry()}>
          {EXAM_ENTRY}
        </button>
        <button type="button" class="btn back" onClick={() => handlers.onBack()}>
          {BACK}
        </button>
      </div>
      {track !== null && state === "ready" && (
        <TrackDelete error={deleteFailed === true} onDelete={() => handlers.onDeleteTrack(trackId)} />
      )}
    </section>
  );
}

/**
 * Track detail: goal, deadline, progress and velocity, the finish-early and too-slow notes, the drop
 * reason, and the sources with "This track has no sources yet." when there are none. Error and
 * offline states show their message in place of the track. Add source, Quiz, Enter exam results and Back always show.
 */
export function renderTrackDetail(props: TrackDetailProps, handlers: TrackDetailHandlers): HTMLElement {
  return mountPreactRoot(TrackDetail,{ ...props, handlers });
}
