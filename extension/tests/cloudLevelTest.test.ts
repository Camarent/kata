import { describe, expect, it } from "vitest";
import {
  loadCloudSetups,
  saveEntryTraits,
  saveLevel,
  saveSetup,
  type CloudSetup,
  type CloudSetups,
} from "../src/cloudSetups";
import { testLevels, type LevelTestDeps, type LevelTestResult } from "../src/cloudLevelTest";
import type { StorageArea } from "../src/tokenStore";

const FIRST = "https://first.test/v1";
const SECOND = "https://second.test/v1";
const FIRST_SETUP: CloudSetup = { id: "s1", name: "First", kind: "openai", baseUrl: FIRST, apiKey: "sk-first-key" };
const SECOND_SETUP: CloudSetup = { id: "s2", name: "Second", kind: "openai", baseUrl: SECOND, apiKey: "sk-second-key" };

type Task = "quick" | "strong" | "image";
type Answer = { status: number; text: string } | "drop";
interface Call {
  url: string;
  task: Task;
  body: string;
}
type Replies = (call: Call) => Answer;

interface Fake {
  deps: LevelTestDeps;
  sent: string[];
}

/** The task a request body asks, read from the system text each test task uses. */
function taskOf(body: string): Task {
  if (body.includes("Name the colour")) return "image";
  if (body.includes("Extract the block")) return "strong";
  return "quick";
}

function chatReply(text: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

/** A fake of the providers: records each URL it is sent to and answers with the given reply. */
function fakeProvider(replies: Replies, grants = true): Fake {
  const sent: string[] = [];
  const fetchFn = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const body = String(init?.body);
    sent.push(url);
    const answer = replies({ url, task: taskOf(body), body });
    if (answer === "drop") return Promise.reject(new TypeError("fetch failed"));
    if (answer.status === 200) return Promise.resolve(chatReply(answer.text));
    return Promise.resolve(new Response(JSON.stringify({ error: answer.text }), { status: answer.status }));
  };
  return {
    sent,
    deps: {
      fetch: fetchFn,
      permissions: { contains: ({ origins }) => Promise.resolve(origins.every(() => grants)) },
    },
  };
}

/** An in-memory storage area: the same get, set and remove the add-on's storage has. */
function memoryArea(): StorageArea {
  const data: Record<string, unknown> = {};
  return {
    get: (key) => Promise.resolve({ [key]: data[key] }),
    set: (items) => {
      Object.assign(data, items);
      return Promise.resolve();
    },
    remove: (key) => {
      delete data[key];
      return Promise.resolve();
    },
  };
}

/** Saves both setups and one entry per setup id in each level, through the public storage functions. */
async function seed(quick: string[], strong: string[]): Promise<{ area: StorageArea; setups: CloudSetups }> {
  const area = memoryArea();
  await saveSetup(area, FIRST_SETUP);
  await saveSetup(area, SECOND_SETUP);
  const choice = (setupId: string) => ({ setupId, model: `model-${setupId}` });
  await saveLevel(area, "quick", quick.map(choice));
  await saveLevel(area, "strong", strong.map(choice));
  return { area, setups: await loadCloudSetups(area) };
}

function quickAnswer(call: Call): Answer {
  return call.task === "quick" ? { status: 200, text: "CLASS: biology | photosynthesis" } : { status: 200, text: "x" };
}

const STRONG_TEXT = "BLOCK: 3\nCONCEPT: glycolysis | Krebs cycle | electron transport";

function strongAnswer(image: string): Replies {
  return (call) => (call.task === "image" ? { status: 200, text: image } : { status: 200, text: STRONG_TEXT });
}

describe("testLevels", () => {
  it("quick_reports_ok_for_a_classify_reply_in_format", async () => {
    const { area, setups } = await seed(["s1"], []);
    const fake = fakeProvider(quickAnswer);

    const results = await testLevels(setups, area, fake.deps);

    expect(results).toEqual<LevelTestResult[]>([
      { level: "quick", setupName: "First", model: "model-s1", outcome: "ok", warnings: [] },
    ]);
  });

  it("format_warning_when_the_quick_reply_is_outside_the_format", async () => {
    const { area, setups } = await seed(["s1"], []);
    const fake = fakeProvider(() => ({ status: 200, text: "Sure, it is biology." }));

    const results = await testLevels(setups, area, fake.deps);

    expect(results[0]).toMatchObject({ outcome: "ok", warnings: ["format"] });
  });

  it("format_warning_when_the_strong_concept_has_fewer_than_three_fields", async () => {
    const { area, setups } = await seed([], ["s1"]);
    const fake = fakeProvider((call) =>
      call.task === "image"
        ? { status: 200, text: "COLOR: red" }
        : { status: 200, text: "BLOCK: 3\nCONCEPT: glycolysis | Krebs" },
    );

    const results = await testLevels(setups, area, fake.deps);

    expect(results[0]).toMatchObject({ outcome: "ok", warnings: ["format"] });
  });

  it("strong_reply_in_format_with_right_colour_has_no_warning", async () => {
    const { area, setups } = await seed([], ["s1"]);
    const fake = fakeProvider(strongAnswer("COLOR: red"));

    const results = await testLevels(setups, area, fake.deps);

    expect(results[0]).toMatchObject({ outcome: "ok", warnings: [] });
  });

  it("right_colour_stores_reads_images_true", async () => {
    const { area, setups } = await seed([], ["s1"]);
    const fake = fakeProvider(strongAnswer("COLOR: red"));

    await testLevels(setups, area, fake.deps);

    const stored = await loadCloudSetups(area);
    expect(stored.levels.strong[0]?.readsImages).toBe(true);
  });

  it("wrong_colour_stores_reads_images_false_and_warns_no_images", async () => {
    const { area, setups } = await seed([], ["s1"]);
    const fake = fakeProvider(strongAnswer("COLOR: blue"));

    const results = await testLevels(setups, area, fake.deps);

    expect(results[0]).toMatchObject({ outcome: "ok", warnings: ["no_images"] });
    expect((await loadCloudSetups(area)).levels.strong[0]?.readsImages).toBe(false);
  });

  it("refused_image_request_stores_reads_images_false", async () => {
    const { area, setups } = await seed([], ["s1"]);
    const fake = fakeProvider((call) =>
      call.task === "image"
        ? { status: 400, text: "image input is not supported" }
        : { status: 200, text: STRONG_TEXT },
    );

    const results = await testLevels(setups, area, fake.deps);

    expect(results[0]).toMatchObject({ outcome: "ok", warnings: ["no_images"] });
    expect((await loadCloudSetups(area)).levels.strong[0]?.readsImages).toBe(false);
  });

  it("other_image_failure_leaves_reads_images_as_it_was", async () => {
    const { area, setups } = await seed([], ["s1"]);
    await saveEntryTraits(area, "strong", "s1", "model-s1", { limitField: "max_tokens", readsImages: true });
    const fake = fakeProvider((call) =>
      call.task === "image" ? { status: 500, text: "server down" } : { status: 200, text: STRONG_TEXT },
    );

    const results = await testLevels(await loadCloudSetups(area), area, fake.deps);

    expect(results[0]).toMatchObject({ outcome: "ok", warnings: [] });
    expect((await loadCloudSetups(area)).levels.strong[0]?.readsImages).toBe(true);
  });

  it("limit_field_rejection_is_asked_once_more_with_max_completion_tokens", async () => {
    const { area, setups } = await seed(["s1"], []);
    const fake = fakeProvider((call) =>
      call.body.includes('"max_completion_tokens"')
        ? { status: 200, text: "CLASS: biology | photosynthesis" }
        : { status: 400, text: "use max_completion_tokens instead" },
    );

    const results = await testLevels(setups, area, fake.deps);

    expect(results[0]).toMatchObject({ outcome: "ok", warnings: [] });
    expect(fake.sent).toHaveLength(2);
    expect((await loadCloudSetups(area)).levels.quick[0]?.limitField).toBe("max_completion_tokens");
  });

  it("missing_permission_gives_permission_missing_and_sends_no_request", async () => {
    const { area, setups } = await seed(["s1"], []);
    const fake = fakeProvider(quickAnswer, false);

    const results = await testLevels(setups, area, fake.deps);

    expect(results[0]).toMatchObject({ setupName: "First", outcome: "permission_missing", warnings: [] });
    expect(fake.sent).toHaveLength(0);
  });

  it("failure_of_one_entry_does_not_stop_the_next_and_names_its_own_setup", async () => {
    const { area, setups } = await seed(["s1", "s2"], []);
    const fake = fakeProvider((call) => (call.url.startsWith(FIRST) ? "drop" : quickAnswer(call)));

    const results = await testLevels(setups, area, fake.deps);

    expect(results).toEqual<LevelTestResult[]>([
      { level: "quick", setupName: "First", model: "model-s1", outcome: "offline", warnings: [] },
      { level: "quick", setupName: "Second", model: "model-s2", outcome: "ok", warnings: [] },
    ]);
  });

  it("results_never_hold_a_key", async () => {
    const { area, setups } = await seed(["s1"], ["s2"]);
    const fake = fakeProvider((call) => quickAnswer(call));

    const results = await testLevels(setups, area, fake.deps);

    expect(JSON.stringify(results)).not.toContain("sk-first-key");
    expect(JSON.stringify(results)).not.toContain("sk-second-key");
  });
});
