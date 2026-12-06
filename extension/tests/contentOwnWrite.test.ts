import { afterEach, describe, expect, it } from "vitest";
import {
  ownWrite,
  registerContentScript,
  type ContentMessage,
  type RuntimeLike,
} from "../src/content";

/** Lets the page observers deliver their queued mutation records. */
async function flushObservers(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Registers the content script with a fake runtime and returns the watch-capable listener and sent messages. */
function registerWithRuntime(): {
  send: (message: ContentMessage) => void;
  sent: unknown[];
} {
  let listener:
    | ((m: unknown, s: unknown, r: (x: unknown) => void) => boolean | void)
    | undefined;
  const sent: unknown[] = [];
  const runtime: RuntimeLike = {
    onMessage: {
      addListener(l) {
        listener = l;
      },
    },
    sendMessage: async (message) => {
      sent.push(message);
      return undefined;
    },
  };
  registerContentScript(runtime, document);
  return {
    sent,
    send: (message) => {
      listener?.(message, {}, () => undefined);
    },
  };
}

describe("ownWrite keeps kata's own DOM writes away from the page watcher", () => {
  let runtime: ReturnType<typeof registerWithRuntime> | undefined;

  afterEach(() => {
    runtime?.send({ type: "unwatch" });
    runtime = undefined;
    document.body.innerHTML = "";
  });

  it("does not report a DOM write made inside ownWrite to the page watcher", async () => {
    document.body.innerHTML = "<p>page</p>";
    runtime = registerWithRuntime();
    runtime.send({ type: "watch" });
    await flushObservers();
    runtime.sent.length = 0;

    ownWrite(() => {
      const mark = document.createElement("span");
      mark.className = "kata-mark";
      document.body.appendChild(mark);
    });
    await flushObservers();

    expect(runtime.sent).toEqual([]);
  });

  it("reports a DOM write made outside ownWrite to the page watcher", async () => {
    document.body.innerHTML = "<p>page</p>";
    runtime = registerWithRuntime();
    runtime.send({ type: "watch" });
    await flushObservers();
    runtime.sent.length = 0;

    document.body.appendChild(document.createElement("div"));
    await flushObservers();

    expect(runtime.sent).toEqual([{ type: "page:mutated" }]);
  });
});
