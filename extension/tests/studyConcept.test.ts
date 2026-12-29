import { describe, expect, it } from "vitest";
import { CoreHttpError } from "../src/coreClientErrors";
import type { GraphPageOut } from "../src/coreClientGraph";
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

