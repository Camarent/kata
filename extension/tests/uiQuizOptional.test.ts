import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, render } from "preact";
import {
  INLINE_QUIZ_PIN_PENDING_COPY,
  TEXT_INLINE_QUIZ_PIN,
} from "../src/ui/strings";
import {
  QUIZ_PIN_MIN_NEW_CONCEPTS,
  QuizPin,
  renderQuizPin,
  type QuizPinProps,
} from "../src/ui/overlay/quizPin";

const PAGE_URL = "/section";
const OTHER_PAGE_URL = "/other-section";

const pinProps = { newConceptCount: 3, focus: false, offline: false };

/** Mounts the QuizPin component into a detached element and returns that element. */
function mountQuizPin(props: QuizPinProps): HTMLElement {
  const host = document.createElement("div");
  render(
    h(QuizPin, { ...props, actions: { onStart: vi.fn() }, onDismiss: vi.fn() }),
    host,
  );
  return host;
}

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

describe("quiz pin hide rule", () => {
  beforeEach(() => {
    history.replaceState(null, "", PAGE_URL);
  });

  afterEach(() => {
    sessionStorage.clear();
    history.replaceState(null, "", "/");
  });

  it("hides the pin through QuizPin and renderQuizPin when exam mode blocks it", () => {
    const props = { ...pinProps, blocked: true };
    expect(mountQuizPin(props).querySelector(".kata-quiz-pin")).toBeNull();
    expect(renderQuizPin(document, props, { onStart: vi.fn() })).toBeNull();
  });

  it("hides the pin through QuizPin and renderQuizPin in focus mode", () => {
    const props = { ...pinProps, focus: true };
    expect(mountQuizPin(props).querySelector(".kata-quiz-pin")).toBeNull();
    expect(renderQuizPin(document, props, { onStart: vi.fn() })).toBeNull();
  });

  it("hides the pin through QuizPin and renderQuizPin below the new-concept threshold", () => {
    const props = {
      ...pinProps,
      newConceptCount: QUIZ_PIN_MIN_NEW_CONCEPTS - 1,
    };
    expect(mountQuizPin(props).querySelector(".kata-quiz-pin")).toBeNull();
    expect(renderQuizPin(document, props, { onStart: vi.fn() })).toBeNull();
  });

  it("shows the pin through QuizPin and renderQuizPin at the threshold when no rule applies", () => {
    const props = { ...pinProps, newConceptCount: QUIZ_PIN_MIN_NEW_CONCEPTS };
    expect(mountQuizPin(props).querySelector(".kata-quiz-pin")).not.toBeNull();
    expect(renderQuizPin(document, props, { onStart: vi.fn() })).not.toBeNull();
  });
});
