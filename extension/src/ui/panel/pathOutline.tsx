import type { JSX } from "preact";
import { flushSync } from "preact/compat";
import { useRef, useState } from "preact/hooks";
import type { OutlineIn, PathOut } from "../../coreClientPath";
import { mountPreactRoot } from "../jsx/mount";
import { userMessage } from "../userMessage";
import { PATH_COPY } from "./pathCopy";

/** Props of the outline screen: the path as the core sent it, and whether the core is down. */
export interface PathOutlineProps {
  path: PathOut;
  serverDown: boolean;
}

/** What the outline screen calls: save the rows, start the course, or leave the outline without saving. */
export interface PathOutlineHandlers {
  onSave: (outline: OutlineIn) => Promise<void>;
  onStart: () => Promise<void>;
  onCancelOutline: () => void;
}

type PathLesson = PathOut["lessons"][number];

/** One lesson row of the outline: its id, the title as typed, and its concept names. */
interface OutlineRow {
  id: number;
  title: string;
  concepts: PathLesson["concepts"];
}

function rowsOf(path: PathOut): OutlineRow[] {
  return path.lessons.map((lesson) => ({ id: lesson.id, title: lesson.title, concepts: lesson.concepts }));
}

/** The outline the core takes: every row in shown order with its id, title and concept ids. */
function outlineOf(rows: readonly OutlineRow[]): OutlineIn {
  return {
    lessons: rows.map((row) => ({
      id: row.id,
      title: row.title,
      concept_ids: row.concepts.map((concept) => concept.id),
    })),
  };
}

type OutlineViewProps = PathOutlineProps & { readonly handlers: PathOutlineHandlers };

/** Course outline: a row per lesson with its title field and concept names, move up, move down, remove, then save and start. */
function PathOutline(props: OutlineViewProps): JSX.Element {
  const { handlers, path } = props;
  const [rows, setRows] = useState<OutlineRow[]>(() => rowsOf(path));
  // The outline the core last took; the rows differ from it when a save is due before Start course.
  const savedOutline = useRef(JSON.stringify(outlineOf(rowsOf(path))));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const setTitle = (id: number, title: string): void => {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, title } : row)));
  };
  const move = (index: number, target: number): void => {
    setRows((prev) => {
      const next = [...prev];
      const moved = next[index];
      const other = next[target];
      if (moved === undefined || other === undefined) return prev;
      next[index] = other;
      next[target] = moved;
      return next;
    });
  };
  const remove = (id: number): void => {
    setRows((prev) => (prev.length > 1 ? prev.filter((row) => row.id !== id) : prev));
  };

  const saveRows = async (): Promise<void> => {
    const outline = outlineOf(rows);
    await handlers.onSave(outline);
    savedOutline.current = JSON.stringify(outline);
  };
  // One call at a time: the buttons are off while it runs; a failure shows its message and keeps the rows.
  const runCall = async (call: () => Promise<void>): Promise<void> => {
    setError("");
    // flushSync: the buttons are off at once, before the call settles.
    flushSync(() => setBusy(true));
    try {
      await call();
    } catch (err) {
      setError(userMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const save = (): void => void runCall(saveRows);
  const start = (): void =>
    void runCall(async () => {
      if (JSON.stringify(outlineOf(rows)) !== savedOutline.current) await saveRows();
      await handlers.onStart();
    });

  const actionsOff = busy || props.serverDown;
  return (
    <section class="path-outline">
      <h2>{PATH_COPY.heading}</h2>
      <p class="path-outline-note">{PATH_COPY.note}</p>
      <ol class="path-outline-rows">
        {rows.map((row, index) => (
          <li class="path-lesson-row" key={row.id}>
            <label class="path-lesson-title">
              {PATH_COPY.titleLabel}
              <input type="text" value={row.title} onInput={(event) => setTitle(row.id, event.currentTarget.value)} />
            </label>
            <ul class="path-concepts">
              {row.concepts.map((concept) => (
                <li key={concept.id}>{concept.label}</li>
              ))}
            </ul>
            <button
              type="button"
              class="btn"
              aria-label={`${PATH_COPY.moveUp}: ${row.title}`}
              disabled={busy || index === 0}
              onClick={() => move(index, index - 1)}
            >
              {PATH_COPY.moveUp}
            </button>
            <button
              type="button"
              class="btn"
              aria-label={`${PATH_COPY.moveDown}: ${row.title}`}
              disabled={busy || index === rows.length - 1}
              onClick={() => move(index, index + 1)}
            >
              {PATH_COPY.moveDown}
            </button>
            <button
              type="button"
              class="btn"
              aria-label={`${PATH_COPY.remove}: ${row.title}`}
              disabled={busy || rows.length === 1}
              onClick={() => remove(row.id)}
            >
              {PATH_COPY.remove}
            </button>
          </li>
        ))}
      </ol>
      <p class="path-error" role="alert">
        {error}
      </p>
      <div class="path-outline-actions">
        <button type="button" class="btn" disabled={actionsOff} onClick={save}>
          {PATH_COPY.save}
        </button>
        <button type="button" class="btn" disabled={actionsOff} onClick={start}>
          {PATH_COPY.start}
        </button>
        {path.accepted && (
          <button type="button" class="btn" disabled={busy} onClick={() => handlers.onCancelOutline()}>
            {PATH_COPY.cancel}
          </button>
        )}
      </div>
      {props.serverDown && <p class="path-outline-notice">{PATH_COPY.serverDown}</p>}
    </section>
  );
}

/**
 * Course outline for a path: a row per lesson with a labelled title field and its concept names, Move up,
 * Move down and Remove (each named by the lesson title), then Save outline and Start course. Start course
 * saves the changed rows first and does not start when the save fails. A path that is accepted also shows
 * Cancel, which leaves the outline without saving. While a call runs the buttons are off; serverDown turns
 * Save and Start off and says why. The rows are taken from the path once at mount: a new path means a new mount.
 */
export function renderPathOutline(props: PathOutlineProps, handlers: PathOutlineHandlers): HTMLElement {
  return mountPreactRoot(PathOutline, { ...props, handlers });
}
