import { describe, expect, it } from "vitest";
import { coreReply, fakeCoreClient, fakeCoreFetch } from "./helpers/coreMocks";
import { readText } from "./helpers/nodeFs";

const BASE = "http://127.0.0.1:8080";

describe("coreReply", () => {
  it("answers a typed body with the declared status", async () => {
    const res = coreReply("GET /auth/me", { name: "kata", user_id: 7 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "kata", user_id: 7 });
  });

  it("answers a 204 route with an empty body", async () => {
    const res = coreReply("DELETE /concepts/{concept_id}", undefined);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("takes a second declared status for a route that declares 200 | 202", async () => {
    const res = coreReply("GET /exam-mode/import/{ticket}", { status: "pending", ticket: 3 }, { status: 202 });
    expect(res.status).toBe(202);
  });
});

describe("fakeCoreFetch", () => {
  it("answers a typed handler for a real route key with the body and declared status", async () => {
    const fetchImpl = fakeCoreFetch({
      "GET /auth/me": () => ({ name: "kata", user_id: 7 }),
    });
    const res = await fetchImpl(`${BASE}/auth/me`, { method: "GET" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "kata", user_id: 7 });
    expect(fetchImpl.calls).toHaveLength(1);
  });

  it("answers a 204 route with an empty body", async () => {
    const fetchImpl = fakeCoreFetch({ "DELETE /concepts/{concept_id}": () => undefined });
    const res = await fetchImpl(`${BASE}/concepts/7`, { method: "DELETE" });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("matches a path template against a concrete URL and not a different one", async () => {
    const fetchImpl = fakeCoreFetch({ "DELETE /concepts/{concept_id}": () => undefined });
    await expect(fetchImpl(`${BASE}/concepts/7`, { method: "DELETE" })).resolves.toBeInstanceOf(Response);
    await expect(fetchImpl(`${BASE}/concepts/7/mark`, { method: "DELETE" })).rejects.toThrow(
      "unhandled core request: DELETE /concepts/7/mark",
    );
  });

  it("throws on an unhandled request, naming it", async () => {
    const fetchImpl = fakeCoreFetch({ "GET /auth/me": () => ({ name: "kata", user_id: 7 }) });
    await expect(fetchImpl(`${BASE}/topics`, { method: "GET" })).rejects.toThrow("unhandled core request: GET /topics");
  });
});

describe("fakeCoreClient", () => {
  it("returns an override", async () => {
    const client = fakeCoreClient({ setKnown: async () => undefined });
    await expect(client.setKnown(1)).resolves.toBeUndefined();
  });

  it("throws on an unset method, naming it", () => {
    const client = fakeCoreClient({});
    expect(() => client.probe()).toThrow("unexpected core call: probe");
  });
});

describe("typed handler shape", () => {
  it("rejects a handler body of the wrong shape", () => {
    fakeCoreFetch({
      // @ts-expect-error a body without name and user_id is not a MeResponse
      "GET /auth/me": () => ({ wrong: true }),
    });
  });
});

describe("readText", () => {
  it("reads the add-on package file and finds its name", () => {
    expect(readText("package.json")).toContain('"name"');
  });
});
