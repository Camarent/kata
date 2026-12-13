/**
 * Core client calls for the concept library: viewed stamp, ignore, aliases, named lists, page summary and jokes.
 * Each call goes through the CoreClient's one request path (auth, timeout, error mapping).
 */

import type { CoreClient } from "./coreClient";
import type { ConceptAlias, IgnoredConcept, Joke, JokeSource, ListItem, NamedList, SummaryReply } from "./coreClientTypes";
import { CoreHttpError } from "./coreClientErrors";

/** The library calls of one CoreClient. */
export interface LibraryApi {
  markConceptViewed(conceptId: number): Promise<void>;
  listIgnored(): Promise<IgnoredConcept[]>;
  ignoreConcept(conceptId: number): Promise<void>;
  deleteConcept(conceptId: number): Promise<void>;
  unignoreConcept(conceptId: number): Promise<void>;
  listConceptAliases(conceptId: number): Promise<ConceptAlias[]>;
  addConceptAlias(conceptId: number, alias: string): Promise<ConceptAlias>;
  listNamedLists(): Promise<NamedList[]>;
  createNamedList(name: string): Promise<NamedList>;
  listListItems(listId: number): Promise<ListItem[]>;
  addConceptsToList(listId: number, conceptIds: number[]): Promise<number>;
  requestSummary(url: string, text: string): Promise<SummaryReply>;
  cachedSummary(url: string, textSha256: string): Promise<string | null>;
  nextJoke(): Promise<Joke | null>;
  listJokeSources(): Promise<JokeSource[]>;
}

/** Builds the library calls on top of a client's request path. */
export function libraryApi(client: CoreClient): LibraryApi {
  return {
    /** Stamp the last-viewed time of a concept (`POST /concepts/{id}/viewed`). */
    async markConceptViewed(conceptId) {
      await client.request("POST", `/concepts/${encodeURIComponent(conceptId)}/viewed`);
    },

    /** Concepts the caller ignores (`GET /concepts/ignored`). */
    listIgnored() {
      return client.request<IgnoredConcept[]>("GET", "/concepts/ignored");
    },

    /** Hide a concept from the caller's lists; its marks stay (`PUT /concepts/{id}/ignore`). */
    async ignoreConcept(conceptId) {
      await client.request("PUT", `/concepts/${encodeURIComponent(conceptId)}/ignore`);
    },

    /** Hard-delete a concept the caller owns, with its marks and aliases (`DELETE /concepts/{id}`). */
    async deleteConcept(conceptId) {
      await client.request("DELETE", `/concepts/${encodeURIComponent(conceptId)}`);
    },

    /** Show an ignored concept in the caller's lists again (`DELETE /concepts/{id}/ignore`). */
    async unignoreConcept(conceptId) {
      await client.request("DELETE", `/concepts/${encodeURIComponent(conceptId)}/ignore`);
    },

    /** Shared and own aliases of a concept (`GET /concepts/{id}/aliases`). */
    listConceptAliases(conceptId) {
      return client.request<ConceptAlias[]>("GET", `/concepts/${encodeURIComponent(conceptId)}/aliases`);
    },

    /** Add a private alias to a concept (`POST /concepts/{id}/aliases`). Throws CoreHttpError 409 when it exists. */
    addConceptAlias(conceptId, alias) {
      return client.request<ConceptAlias>("POST", `/concepts/${encodeURIComponent(conceptId)}/aliases`, { alias });
    },

    /** The caller's named lists in name order (`GET /v1/lists`). */
    listNamedLists() {
      return client.request<NamedList[]>("GET", "/v1/lists");
    },

    /** Creates an empty named list (`POST /v1/lists`); throws CoreHttpError 409 on a duplicate name, 422 on blank. */
    createNamedList(name) {
      return client.request<NamedList>("POST", "/v1/lists", { name });
    },

    /** The visible concepts of one list in label order (`GET /v1/lists/{id}/items`). Throws CoreHttpError 404 when not owned. */
    async listListItems(listId) {
      const reply = await client.request<{ items: ListItem[] }>("GET", `/v1/lists/${encodeURIComponent(listId)}/items`);
      return reply.items;
    },

    /** Adds concepts to one list (`POST /v1/lists/{id}/concepts`); returns how many were added. */
    async addConceptsToList(listId, conceptIds) {
      const reply = await client.request<{ added: number }>("POST", `/v1/lists/${encodeURIComponent(listId)}/concepts`, {
        concept_ids: conceptIds,
      });
      return reply.added;
    },

    /** Summary of a page: the cached one (200) or a queued job id (202) (`POST /summary`). */
    requestSummary(url, text) {
      return client.request<SummaryReply>("POST", "/summary", { url, text });
    },

    /** The cached summary of a page text, or null when none is cached (`GET /summary`, 404). */
    async cachedSummary(url, textSha256) {
      try {
        const res = await client.request<{ summary: string }>(
          "GET",
          `/summary?${new URLSearchParams({ url, text_sha256: textSha256 }).toString()}`,
        );
        return res.summary;
      } catch (err) {
        if (err instanceof CoreHttpError && err.status === 404) return null;
        throw err;
      }
    },

    /** The next cached joke (`GET /jokes/next`). Null when jokes are off or none is cached (404). */
    async nextJoke() {
      try {
        return await client.request<Joke>("GET", "/jokes/next");
      } catch (err) {
        if (err instanceof CoreHttpError && err.status === 404) return null;
        throw err;
      }
    },

    /** The enabled joke sources, in list order (`GET /jokes/sources`). */
    listJokeSources() {
      return client.request<JokeSource[]>("GET", "/jokes/sources");
    },
  };
}
