import { describe, expect, it, vi } from "vitest";
import type { Backend } from "../src/backgroundBackendTypes";
import { createBackend } from "../src/backgroundBackend";
import { CoreHttpError } from "../src/coreClientErrors";
import type { GraphPageOut } from "../src/coreClientGraph";
import { gateBackend } from "../src/examModeGate";
import { handlePanelMessage } from "../src/backgroundPanel";
import type { ChromeLike } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";
import { findStudyConcept, matchStudyConcept, normalizeName, type StudyConceptId } from "../src/studyConcept";

type GraphConceptRefOut = GraphPageOut["concepts"][number];

const PAGE_KEY = "https://example.test/page";

function concept(id: number, name: string): GraphConceptRefOut {
  return { id, name, trust: "stored" };
}

function makePage(concepts: GraphConceptRefOut[]): GraphPageOut {
  return { concepts, contexts: [], mentions: [], page_key: PAGE_KEY, points: [] };
}

/** A graph reader that answers with one canned page or throws one canned error. */
function readerOf(result: GraphPageOut | Error) {
  return {
    graphPage: async (_pageKey: string): Promise<GraphPageOut> => {
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

describe("normalizeName", () => {
  it("compares names after NFKC, trimming, white space joining and lower case", () => {
    expect(normalizeName("  Ｍｏｒｔｇａｇｅ \t Rate ")).toBe("mortgage rate");
  });
});

describe("matchStudyConcept", () => {
  it("matches the one concept whose name is one of the page concept's names", () => {
    const page = makePage([concept(7, "Mortgage rate"), concept(9, "Inflation")]);
    expect(matchStudyConcept(page, ["MORTGAGE  rate", "Interest rate"])).toEqual({ status: "match", conceptId: 7 });
  });

  it("answers none when no concept of the page has one of the names", () => {
    const page = makePage([concept(7, "Mortgage rate")]);
    expect(matchStudyConcept(page, ["Inflation"])).toEqual({ status: "none" });
  });

  it("answers ambiguous when two concepts match", () => {
    const page = makePage([concept(7, "Mortgage rate"), concept(8, "mortgage  RATE")]);
    expect(matchStudyConcept(page, ["mortgage rate"])).toEqual({ status: "ambiguous" });
  });

  it("counts one concept once even when it is listed twice", () => {
    const page = makePage([concept(7, "Mortgage rate"), concept(7, "Mortgage rate")]);
    expect(matchStudyConcept(page, ["mortgage rate"])).toEqual({ status: "match", conceptId: 7 });
  });

  it("answers none for empty names, never matching a blank concept name", () => {
    const page = makePage([concept(7, "   ")]);
    expect(matchStudyConcept(page, ["", "  "])).toEqual({ status: "none" });
  });
});

describe("findStudyConcept", () => {
  it("answers the study concept id of the page concept on the stored graph", async () => {
    const reader = readerOf(makePage([concept(7, "Mortgage rate")]));
    expect(await findStudyConcept(reader, PAGE_KEY, ["Mortgage rate"])).toEqual({ status: "match", conceptId: 7 });
  });

  it("answers none, with no id, when the page has no stored graph (404)", async () => {
    const reader = readerOf(new CoreHttpError(404));
    const result = await findStudyConcept(reader, PAGE_KEY, ["Mortgage rate"]);
    expect(result).toEqual({ status: "none" });
    expect(result).not.toHaveProperty("conceptId");
  });

  it("rethrows any other core error so the panel answers an error", async () => {
    const failure = new CoreHttpError(500, "boom");
    await expect(findStudyConcept(readerOf(failure), PAGE_KEY, ["Mortgage rate"])).rejects.toBe(failure);
  });
});

describe("StudyConceptId", () => {
  it("does not accept a plain number", () => {
    // @ts-expect-error a plain number is not a branded study concept id; only studyConcept.ts makes one
    const plain: StudyConceptId = 7;
    expect(plain).toBe(7);
  });
});

/** A backend over an empty storage and a core that is never reached: the study call is spied. */
function backendWithSpy() {
  const area: StorageArea = {
    async get() {
      return {};
    },
    async set() {},
    async remove() {},
  };
  const backend = createBackend({} as unknown as ChromeLike, area, fetch);
  const studyConcept = vi.spyOn(backend, "studyConcept");
  return { backend, studyConcept };
}

describe("gateBackend studyConcept", () => {
  it("answers none and does not call the backend while exam mode is on", async () => {
    const { backend, studyConcept } = backendWithSpy();
    const gated = gateBackend(backend, { isOn: () => true });
    expect(await gated.studyConcept(PAGE_KEY, ["Mortgage rate"])).toEqual({ status: "none" });
    expect(studyConcept).not.toHaveBeenCalled();
  });

  it("passes the study call to the backend while exam mode is off", async () => {
    const { backend, studyConcept } = backendWithSpy();
    const answer = matchStudyConcept(makePage([concept(7, "Mortgage rate")]), ["Mortgage rate"]);
    studyConcept.mockResolvedValue(answer);
    const gated = gateBackend(backend, { isOn: () => false });
    expect(await gated.studyConcept(PAGE_KEY, ["Mortgage rate"])).toEqual(answer);
    expect(studyConcept).toHaveBeenCalledWith(PAGE_KEY, ["Mortgage rate"]);
  });
});

describe("panel:studyConcept", () => {
  it("sends the url and names to backend.studyConcept and replies with its match", async () => {
    const { backend, studyConcept } = backendWithSpy();
    const answer = matchStudyConcept(makePage([concept(7, "Mortgage rate")]), ["Mortgage rate"]);
    studyConcept.mockResolvedValue(answer);
    const reply = await handlePanelMessage(backend, {
      type: "panel:studyConcept",
      url: PAGE_KEY,
      names: ["Mortgage rate", "Interest rate"],
    });
    expect(studyConcept).toHaveBeenCalledWith(PAGE_KEY, ["Mortgage rate", "Interest rate"]);
    expect(reply).toEqual({ ok: true, data: answer });
  });
});
