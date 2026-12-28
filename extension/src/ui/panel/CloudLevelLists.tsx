import { useState } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";
import { KIND_DEFAULTS } from "../../cloudSetups";
import type { LevelTestResult } from "../../cloudLevelTest";
import {
  CLOUD_LEVELS,
  MAX_LEVEL_ENTRIES,
  type CloudLevel,
} from "../../cloudSetups";
import type { CloudKind } from "../../neutral";
import { TEXT_CLOUD_LEVELS } from "../cloudLevelStrings";
import { TEXT_CLOUD_SETUPS } from "../cloudSetupStrings";
import { PROVIDER_REASON_COPY } from "../strings";

/** A setup a list row can point at: its id, the name to show and its type. */
export interface LevelListSetup {
  id: string;
  name: string;
  kind: CloudKind;
}

/** One row of a level list: the setup id and the model the setup calls. An empty model is not sent. */
export interface LevelListRow {
  setupId: string;
  model: string;
}

/** The rows of one level, in the order the list tries them. */
export interface LevelListDraft {
  level: CloudLevel;
  rows: readonly LevelListRow[];
}

/** What the lists show: the setups to choose from, one draft per level, and the last test results. */
export interface CloudLevelListsView {
  setups: readonly LevelListSetup[];
  lists: readonly LevelListDraft[];
  testResults: readonly LevelTestResult[];
  testing: boolean;
}

/** The actions. Save sends one level with its rows in shown order; Test sends every list as it is shown. */
export interface CloudLevelListsHandlers {
  onSave: (level: CloudLevel, rows: readonly LevelListRow[]) => void;
  onTest: (lists: readonly LevelListDraft[]) => void;
}

/** Level names as the page shows them; the setup page and the lists share them. */
export const LEVEL_NAMES: Readonly<Record<CloudLevel, string>> = {
  quick: TEXT_CLOUD_SETUPS.levelQuick,
  strong: TEXT_CLOUD_SETUPS.levelStrong,
};

const LEVEL_COVERS: Readonly<Record<CloudLevel, string>> = {
  quick: TEXT_CLOUD_LEVELS.coversQuick,
  strong: TEXT_CLOUD_LEVELS.coversStrong,
};

/** The model an empty Anthropic row takes. Both levels start on the same default until a per-level default exists. */
const LEVEL_DEFAULT_MODEL: Readonly<Record<CloudLevel, string>> = {
  quick: KIND_DEFAULTS.anthropic.model,
  strong: KIND_DEFAULTS.anthropic.model,
};

function isCopyReason(
  reason: string,
): reason is keyof typeof PROVIDER_REASON_COPY {
  return Object.hasOwn(PROVIDER_REASON_COPY, reason);
}

/** The reason a test did not answer: the provider copy where one exists, else the reason word. */
function reasonText(reason: string): string {
  return isCopyReason(reason) ? PROVIDER_REASON_COPY[reason].happened : reason;
}

/** One result line: the level, the setup, the model, then either that it works or the reason, then the warnings. */
function resultText(result: LevelTestResult): string {
  const outcome =
    result.outcome === "ok"
      ? TEXT_CLOUD_LEVELS.testWorks
      : reasonText(result.outcome);
  const warnings = result.warnings.map((warning) =>
    warning === "format"
      ? TEXT_CLOUD_LEVELS.formatWarning
      : TEXT_CLOUD_LEVELS.noImagesWarning,
  );
  return [
    `${LEVEL_NAMES[result.level]}: ${result.setupName}, ${result.model}: ${outcome}.`,
    ...warnings,
  ].join(" ");
}

/** Replaces the rows of one level; the other levels keep their rows. */
function withRows(
  lists: readonly LevelListDraft[],
  level: CloudLevel,
  rows: readonly LevelListRow[],
): readonly LevelListDraft[] {
  return lists.map((draft) =>
    draft.level === level ? { level, rows } : draft,
  );
}

/** The rows as edited, and the stored lists the edit started from. */
interface ListEdit {
  stored: readonly LevelListDraft[];
  lists: readonly LevelListDraft[];
}

/**
 * The lists to show: the stored rows of each level, or the edited rows while that level's stored rows are
 * still the ones the edit started from. The page first draws before storage is read, and a save redraws it.
 */
function shownLists(
  edit: ListEdit,
  stored: readonly LevelListDraft[],
): readonly LevelListDraft[] {
  const rowsText = (lists: readonly LevelListDraft[], level: CloudLevel) =>
    JSON.stringify(lists.find((draft) => draft.level === level)?.rows);
  return stored.map((draft) =>
    rowsText(edit.stored, draft.level) === rowsText(stored, draft.level)
      ? (edit.lists.find((edited) => edited.level === draft.level) ?? draft)
      : draft,
  );
}

/** The Quick and Strong lists: one section per level, its rows, Save, and the Test button with its results. */
export function CloudLevelLists({
  view,
  handlers,
}: {
  view: CloudLevelListsView;
  handlers: CloudLevelListsHandlers;
}): JSX.Element {
  const [edit, setEdit] = useState<ListEdit>({
    stored: view.lists,
    lists: view.lists,
  });
  const lists = shownLists(edit, view.lists);
  const hasSetups = view.setups.length > 0;
  const allEmpty = lists.every((draft) => draft.rows.length === 0);

  const rowsOf = (level: CloudLevel): readonly LevelListRow[] =>
    lists.find((draft) => draft.level === level)?.rows ?? [];

  const setRows = (level: CloudLevel, rows: readonly LevelListRow[]): void => {
    setEdit((current) => ({
      stored: view.lists,
      lists: withRows(shownLists(current, view.lists), level, rows),
    }));
  };

  /** Choosing an Anthropic setup fills an empty model with the level default; an OpenAI-compatible setup leaves it as is. */
  const chooseSetup = (
    level: CloudLevel,
    index: number,
    setupId: string,
  ): void => {
    const setup = view.setups.find((candidate) => candidate.id === setupId);
    if (setup === undefined) return;
    const rows = rowsOf(level).map((row, at) => {
      if (at !== index) return row;
      const fill = setup.kind === "anthropic" && row.model === "";
      return { setupId, model: fill ? LEVEL_DEFAULT_MODEL[level] : row.model };
    });
    setRows(level, rows);
  };

  const changeModel = (
    level: CloudLevel,
    index: number,
    model: string,
  ): void => {
    setRows(
      level,
      rowsOf(level).map((row, at) => (at === index ? { ...row, model } : row)),
    );
  };

  const addFallback = (level: CloudLevel): void => {
    const rows = rowsOf(level);
    const first = view.setups[0];
    if (rows.length >= MAX_LEVEL_ENTRIES || first === undefined) return;
    const model = first.kind === "anthropic" ? LEVEL_DEFAULT_MODEL[level] : "";
    setRows(level, [...rows, { setupId: first.id, model }]);
  };

  const moveUp = (level: CloudLevel): void => {
    const [first, second] = rowsOf(level);
    if (first === undefined || second === undefined) return;
    setRows(level, [second, first]);
  };

  const removeRow = (level: CloudLevel, index: number): void => {
    setRows(
      level,
      rowsOf(level).filter((_, at) => at !== index),
    );
  };

  const renderRow = (
    level: CloudLevel,
    row: LevelListRow,
    index: number,
  ): JSX.Element => (
    <li key={index} class="cloud-level-row">
      {index === 1 && (
        <span class="cloud-level-role">{TEXT_CLOUD_LEVELS.fallback}</span>
      )}
      <label class="cloud-setup-field">
        {TEXT_CLOUD_LEVELS.rowSetup}
        <select
          value={row.setupId}
          class="cloud-level-setup"
          onChange={(event: TargetedEvent<HTMLSelectElement>) =>
            chooseSetup(level, index, event.currentTarget.value)
          }
        >
          {view.setups.map((setup) => (
            <option key={setup.id} value={setup.id}>
              {setup.name}
            </option>
          ))}
        </select>
      </label>{" "}
      <label class="cloud-setup-field">
        {TEXT_CLOUD_LEVELS.rowModel}
        <input
          type="text"
          value={row.model}
          class="cloud-level-model"
          onInput={(event: TargetedEvent<HTMLInputElement>) =>
            changeModel(level, index, event.currentTarget.value)
          }
        />
      </label>{" "}
      {index === 1 && (
        <button
          type="button"
          class="btn cloud-level-up"
          onClick={() => moveUp(level)}
        >
          {TEXT_CLOUD_LEVELS.moveUp}
        </button>
      )}{" "}
      <button
        type="button"
        class="btn cloud-level-remove"
        onClick={() => removeRow(level, index)}
      >
        {TEXT_CLOUD_LEVELS.remove}
      </button>
    </li>
  );

  const renderLevel = (level: CloudLevel): JSX.Element => {
    const rows = rowsOf(level);
    return (
      <section key={level} class="cloud-level" data-level={level}>
        <h4>{LEVEL_NAMES[level]}</h4>
        <p class="cloud-level-covers">{LEVEL_COVERS[level]}</p>
        {hasSetups ? (
          <>
            <ol class="cloud-level-rows">
              {rows.map((row, index) => renderRow(level, row, index))}
            </ol>
            {rows.length < MAX_LEVEL_ENTRIES && (
              <button
                type="button"
                class="btn cloud-level-add"
                onClick={() => addFallback(level)}
              >
                {TEXT_CLOUD_LEVELS.addFallback}
              </button>
            )}{" "}
            <button
              type="button"
              class="btn cloud-level-save"
              onClick={() => handlers.onSave(level, rows)}
            >
              {TEXT_CLOUD_LEVELS.save}
            </button>
          </>
        ) : (
          <p class="cloud-level-hint">{TEXT_CLOUD_LEVELS.noSetup}</p>
        )}
      </section>
    );
  };

  return (
    <section class="cloud-levels">
      <h4>{TEXT_CLOUD_LEVELS.title}</h4>
      <p class="cloud-levels-notice">{TEXT_CLOUD_LEVELS.sendNotice}</p>
      {CLOUD_LEVELS.map((level) => renderLevel(level))}
      <button
        type="button"
        class="btn cloud-levels-test"
        disabled={view.testing || allEmpty}
        onClick={() => handlers.onTest(lists)}
      >
        {view.testing ? TEXT_CLOUD_LEVELS.testing : TEXT_CLOUD_LEVELS.test}
      </button>
      {view.testResults.length > 0 && (
        <section class="cloud-levels-results">
          <h4>{TEXT_CLOUD_LEVELS.testResults}</h4>
          <ul>
            {view.testResults.map((result, index) => (
              <li key={index} class="cloud-test-result">
                {resultText(result)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
