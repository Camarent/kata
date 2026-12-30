import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { mountPreact } from "../jsx/mount";
import { SCAN_CHUNK_CAP } from "../../config";
import { PRICES_READ_ON, SHIPPED_PRICES, priceOf, type ModelPrice, type PriceEdits } from "../../prices";
import { BackButton } from "./backButton";
import { TEXT_USAGE_PAGE } from "./settingsHome";

/** Use and limits page text. The page is not in the screen inventory. */
export const TEXT_USAGE_BODY = {
  title: TEXT_USAGE_PAGE,
  limit: "Monthly limit (USD)",
  limitNote: "Empty for no limit. The top bar shows when the month's cost is over it.",
  parts: "Changed parts scanned without asking",
  partsNote: `A whole number from 0 to ${SCAN_CHUNK_CAP}. 0 always asks.`,
  pricesTitle: "Model prices",
  pricesNote: `USD per million tokens. Shipped prices were read on ${PRICES_READ_ON}.`,
  input: "Input",
  output: "Output",
  save: "Save",
  remove: "Remove my price",
  yours: "Your price",
  shipped: "Shipped price",
  unpriced: "Used this month, no price",
  newModel: "Model id",
  addPrice: "Add price",
  errLimit: "Enter an amount above zero, or leave the field empty for no limit.",
  errParts: `Enter a whole number from 0 to ${SCAN_CHUNK_CAP}.`,
  errPrice: "Enter a number of USD, zero or more.",
  errModel: "Enter a model id.",
  back: "Back",
} as const;

/** A parsed field: the value, or ok false when the typed text is not valid. */
export type Parsed<T> = { ok: true; value: T } | { ok: false };

/** The monthly limit: an amount above zero, or null (no limit) for an empty field. */
export function parseLimit(text: string): Parsed<number | null> {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? { ok: true, value } : { ok: false };
}

/** The changed parts a rescan sends without asking: a whole number from 0 to the part cap. */
export function parseParts(text: string): Parsed<number> {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false };
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 0 && value <= SCAN_CHUNK_CAP ? { ok: true, value } : { ok: false };
}

/** One USD per million tokens price: a finite number, zero or more. */
export function parsePrice(text: string): Parsed<number> {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false };
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? { ok: true, value } : { ok: false };
}

/** The page's values as the settings state holds them. */
export interface UsageProps {
  limitUsd: number | null;
  prices: PriceEdits;
  rescanAutoParts: number;
  /** Models used this month that have no price, so the page lists them for a price. */
  usedModels: readonly string[];
}

/** The page's saves. Each is called only with values the page has parsed. */
export interface UsageActions {
  onSaveLimit: (limitUsd: number | null) => void | Promise<void>;
  onSavePrice: (model: string, price: ModelPrice) => void | Promise<void>;
  onRemovePrice: (model: string) => void | Promise<void>;
  onSaveParts: (parts: number) => void | Promise<void>;
}

function LimitSection({ limitUsd, onSave }: { limitUsd: number | null; onSave: UsageActions["onSaveLimit"] }): JSX.Element {
  const [text, setText] = useState(limitUsd === null ? "" : String(limitUsd));
  const [failed, setFailed] = useState(false);
  return (
    <section class="usage-limit">
      <label>
        <span>{TEXT_USAGE_BODY.limit}</span>
        <input
          class="limit-input"
          type="text"
          inputMode="decimal"
          value={text}
          aria-invalid={failed ? "true" : undefined}
          onInput={(event) => setText(event.currentTarget.value)}
        />
      </label>
      <p class="usage-note">{TEXT_USAGE_BODY.limitNote}</p>
      {failed ? <p class="field-error" role="alert">{TEXT_USAGE_BODY.errLimit}</p> : null}
      <wa-button
        type="button"
        class="btn save-limit"
        onClick={() => {
          const parsed = parseLimit(text);
          setFailed(!parsed.ok);
          if (parsed.ok) void onSave(parsed.value);
        }}
      >
        {TEXT_USAGE_BODY.save}
      </wa-button>
    </section>
  );
}

function PartsSection({ parts, onSave }: { parts: number; onSave: UsageActions["onSaveParts"] }): JSX.Element {
  const [text, setText] = useState(String(parts));
  const [failed, setFailed] = useState(false);
  return (
    <section class="usage-parts">
      <label>
        <span>{TEXT_USAGE_BODY.parts}</span>
        <input
          class="parts-input"
          type="text"
          inputMode="numeric"
          value={text}
          aria-invalid={failed ? "true" : undefined}
          onInput={(event) => setText(event.currentTarget.value)}
        />
      </label>
      <p class="usage-note">{TEXT_USAGE_BODY.partsNote}</p>
      {failed ? <p class="field-error" role="alert">{TEXT_USAGE_BODY.errParts}</p> : null}
      <wa-button
        type="button"
        class="btn save-parts"
        onClick={() => {
          const parsed = parseParts(text);
          setFailed(!parsed.ok);
          if (parsed.ok) void onSave(parsed.value);
        }}
      >
        {TEXT_USAGE_BODY.save}
      </wa-button>
    </section>
  );
}

/** Input and output fields of one price, with Save and, for the person's own price, Remove. */
function PriceRow({
  model,
  price,
  edited,
  status,
  actions,
}: {
  model: string;
  price: ModelPrice | null;
  edited: boolean;
  status: string;
  actions: UsageActions;
}): JSX.Element {
  const [input, setInput] = useState(price === null ? "" : String(price.input));
  const [output, setOutput] = useState(price === null ? "" : String(price.output));
  const [failed, setFailed] = useState(false);
  return (
    <li class="price-row" data-model={model}>
      <span class="price-model">{model}</span>
      <span class="price-status">{status}</span>
      <label>
        <span>{TEXT_USAGE_BODY.input}</span>
        <input class="price-input" type="text" inputMode="decimal" value={input} onInput={(event) => setInput(event.currentTarget.value)} />
      </label>
      <label>
        <span>{TEXT_USAGE_BODY.output}</span>
        <input class="price-output" type="text" inputMode="decimal" value={output} onInput={(event) => setOutput(event.currentTarget.value)} />
      </label>
      {failed ? <p class="field-error" role="alert">{TEXT_USAGE_BODY.errPrice}</p> : null}
      <wa-button
        type="button"
        class="btn save-price"
        onClick={() => {
          const inputPrice = parsePrice(input);
          const outputPrice = parsePrice(output);
          setFailed(!inputPrice.ok || !outputPrice.ok);
          if (inputPrice.ok && outputPrice.ok) {
            void actions.onSavePrice(model, { input: inputPrice.value, output: outputPrice.value });
          }
        }}
      >
        {TEXT_USAGE_BODY.save}
      </wa-button>
      {edited ? (
        <wa-button type="button" class="btn remove-price" onClick={() => void actions.onRemovePrice(model)}>
          {TEXT_USAGE_BODY.remove}
        </wa-button>
      ) : null}
    </li>
  );
}

/** Form for a price of any model id, including one the list does not show. */
function NewPriceForm({ actions }: { actions: UsageActions }): JSX.Element {
  const [model, setModel] = useState("");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <section class="price-new">
      <label>
        <span>{TEXT_USAGE_BODY.newModel}</span>
        <input class="new-model-input" type="text" value={model} onInput={(event) => setModel(event.currentTarget.value)} />
      </label>
      <label>
        <span>{TEXT_USAGE_BODY.input}</span>
        <input class="new-input-input" type="text" inputMode="decimal" value={input} onInput={(event) => setInput(event.currentTarget.value)} />
      </label>
      <label>
        <span>{TEXT_USAGE_BODY.output}</span>
        <input class="new-output-input" type="text" inputMode="decimal" value={output} onInput={(event) => setOutput(event.currentTarget.value)} />
      </label>
      {failed === null ? null : <p class="field-error" role="alert">{failed}</p>}
      <wa-button
        type="button"
        class="btn add-price"
        onClick={() => {
          const id = model.trim();
          const inputPrice = parsePrice(input);
          const outputPrice = parsePrice(output);
          if (id === "") setFailed(TEXT_USAGE_BODY.errModel);
          else if (!inputPrice.ok || !outputPrice.ok) setFailed(TEXT_USAGE_BODY.errPrice);
          else {
            setFailed(null);
            void actions.onSavePrice(id, { input: inputPrice.value, output: outputPrice.value });
          }
        }}
      >
        {TEXT_USAGE_BODY.addPrice}
      </wa-button>
    </section>
  );
}

/** Model ids the price list shows: shipped ids, the person's edits, then used models with no price; each id once. */
export function priceListModels(prices: PriceEdits, usedModels: readonly string[]): string[] {
  return [...new Set([...Object.keys(SHIPPED_PRICES), ...Object.keys(prices), ...usedModels])];
}

function SettingsUsageView({
  props,
  actions,
  onBack,
}: {
  props: UsageProps;
  actions: UsageActions;
  onBack: (() => void) | undefined;
}): JSX.Element {
  return (
    <section class="settings-usage">
      <h2>{TEXT_USAGE_BODY.title}</h2>
      <LimitSection key={`limit:${props.limitUsd ?? "none"}`} limitUsd={props.limitUsd} onSave={actions.onSaveLimit} />
      <PartsSection key={`parts:${props.rescanAutoParts}`} parts={props.rescanAutoParts} onSave={actions.onSaveParts} />
      <section class="usage-prices">
        <h3>{TEXT_USAGE_BODY.pricesTitle}</h3>
        <p class="usage-note">{TEXT_USAGE_BODY.pricesNote}</p>
        <ul>
          {priceListModels(props.prices, props.usedModels).map((model) => {
            const edited = Object.hasOwn(props.prices, model);
            const price = priceOf(model, props.prices);
            const status = edited ? TEXT_USAGE_BODY.yours : price === null ? TEXT_USAGE_BODY.unpriced : TEXT_USAGE_BODY.shipped;
            // Keyed by the shown price, so a saved or removed edit shows its new values.
            return (
              <PriceRow
                key={`${model}:${price?.input ?? "-"}:${price?.output ?? "-"}:${String(edited)}`}
                model={model}
                price={price}
                edited={edited}
                status={status}
                actions={actions}
              />
            );
          })}
        </ul>
        <NewPriceForm actions={actions} />
      </section>
      <BackButton label={TEXT_USAGE_BODY.back} onBack={onBack} />
    </section>
  );
}

/** Use and limits page: the monthly limit, the automatic parts and the model prices. */
export function renderSettingsUsage(
  props: UsageProps,
  actions: UsageActions,
  onBack: (() => void) | undefined,
): HTMLElement {
  return mountPreact(SettingsUsageView, { props, actions, onBack });
}
