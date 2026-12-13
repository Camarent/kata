import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INLINE_QUIZ_PIN_PENDING_COPY, TEXT_INLINE_QUIZ_PIN } from "../src/ui/strings";
import { renderQuizPin } from "../src/ui/overlay/quizPin";

const PAGE_URL = "/section";
const OTHER_PAGE_URL = "/other-section";

const pinProps = { newConceptCount: 3, focus: false, offline: false };

function buttonNamed(
  card: HTMLElement | null,
  label: string,
): HTMLButtonElement | undefined {
  return Array.from(card?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent === label,
  );
}

describe("quiz offer stays optional", () => {
  beforeEach(() => {
    history.replaceState(null, "", PAGE_URL);
  });

  afterEach(() => {
    sessionStorage.clear();
    history.replaceState(null, "", "/");
  });

  it("closes the pin on Dismiss without starting a quiz and records the dismissal", () => {
    const actions = { onStart: vi.fn() };
    const card = renderQuizPin(document, pinProps, actions);
    buttonNamed(card, INLINE_QUIZ_PIN_PENDING_COPY.dismiss)?.click();
    expect(card?.querySelector(".kata-quiz-pin")).toBeNull();
    expect(actions.onStart).not.toHaveBeenCalled();
    expect(renderQuizPin(document, pinProps, actions)).toBeNull();
  });

  it("does not bring a dismissed offer back for the same page in the same session", () => {
    const actions = { onStart: vi.fn() };
    buttonNamed(
      renderQuizPin(document, pinProps, actions),
      INLINE_QUIZ_PIN_PENDING_COPY.dismiss,
    )?.click();
    expect(renderQuizPin(document, pinProps, actions)).toBeNull();
    expect(
      renderQuizPin(document, { ...pinProps, offline: true }, actions),
    ).toBeNull();
  });

  it("still offers the quiz on another page after a dismissal", () => {
    buttonNamed(
      renderQuizPin(document, pinProps, { onStart: vi.fn() }),
      INLINE_QUIZ_PIN_PENDING_COPY.dismiss,
    )?.click();
    history.replaceState(null, "", OTHER_PAGE_URL);
    const card = renderQuizPin(document, pinProps, { onStart: vi.fn() });
    expect(card?.querySelector("button")?.textContent).toBe(
      TEXT_INLINE_QUIZ_PIN[0],
    );
  });

  it("still shows the pin when the page blocks session storage", () => {
    const blocked = () => {
      throw new Error("storage blocked");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    try {
      const card = renderQuizPin(document, pinProps, { onStart: vi.fn() });
      expect(card?.querySelector(".kata-quiz-pin")).not.toBeNull();
      buttonNamed(card, INLINE_QUIZ_PIN_PENDING_COPY.dismiss)?.click();
      expect(card?.querySelector(".kata-quiz-pin")).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("draws no modal backdrop or dialog that would block the panel or page scroll", () => {
    const card = renderQuizPin(document, pinProps, { onStart: vi.fn() });
    expect(card?.querySelector(".kata-quiz-pin")).not.toBeNull();
    expect(
      card?.querySelector(
        "[role='dialog'], [aria-modal='true'], [class*='backdrop']",
      ),
    ).toBeNull();
  });
});
