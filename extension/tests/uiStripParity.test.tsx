import { describe, expect, it } from "vitest";
import { h } from "preact";
import { renderCard } from "./helpers/preact";
import { readText } from "./helpers/nodeFs";
import { CardScan, type CardScanActions } from "../src/ui/card/cardScan";
import { emptyScanStrip, errorBanner, renderScanStrip, type ScanStripChunk } from "../src/ui/panel/scanStrip";
import { TEXT_CARD_SCAN } from "../src/ui/strings";

const EMPTY = TEXT_CARD_SCAN[2];
const ERROR = TEXT_CARD_SCAN[3];

const actions: CardScanActions = {
  onShowInPanel: () => {},
  onScanAgain: () => {},
  onStop: () => {},
  onBack: () => {},
  onCollapse: () => {},
};

/** The card scan screen in the given state, rendered into a detached host. */
function renderCardScan(kind: "empty" | "error"): HTMLElement {
  return renderCard(h(CardScan, { state: { status: { kind }, focusOn: false }, actions }));
}

describe("strip parity between the card and the panel", () => {
  it("the card's empty strip is exactly the shared emptyScanStrip markup", () => {
    const card = renderCardScan("empty");
    const cardStrip = card.querySelector(".scan-strip-wrap");
    expect(cardStrip).not.toBeNull();
    expect(cardStrip?.outerHTML).toBe(emptyScanStrip(EMPTY).outerHTML);
  });

  it("the card's error strip is exactly the shared errorBanner markup", () => {
    const card = renderCardScan("error");
    const cardBanner = card.querySelector(".banner.err");
    expect(cardBanner).not.toBeNull();
    expect(cardBanner?.outerHTML).toBe(errorBanner(ERROR).outerHTML);
  });

  it("the panel's failed strip embeds the same errorBanner markup the card renders", () => {
    const chunk: ScanStripChunk = { chunkId: 0, state: "failed", position: 1, total: 1, failedCode: "relay_timeout" };
    const panel = renderScanStrip({
      running: false,
      failed: true,
      chunks: [chunk],
      onStop: () => {},
      onRetryChunk: () => {},
      errorText: ERROR,
    });
    const panelBanner = panel.querySelector(".scan-strip-wrap .banner.err");
    const card = renderCardScan("error");
    expect(panelBanner).not.toBeNull();
    expect(panelBanner?.outerHTML).toBe(card.querySelector(".banner.err")?.outerHTML);
    expect(panelBanner?.outerHTML).toBe(errorBanner(ERROR).outerHTML);
  });

  it("cardScan.tsx writes no strip or banner markup of its own, so a copied class turns the markup tests red", () => {
    const source = readText("src/ui/card/cardScan.tsx");
    expect(source).not.toMatch(/["'`]scan-strip/);
    expect(source).not.toMatch(/["'`]banner/);
  });
});
