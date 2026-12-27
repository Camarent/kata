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
  removeConceptFromList(listId: number, conceptId: number): Promise<void>;
  deleteNamedList(listId: number): Promise<void>;
  renameList(listId: number, name: string): Promise<NamedList>;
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
      await client.request("POST /concepts/{concept_id}/viewed", { path: { concept_id: conceptId } });
    },

    /** Concepts the caller ignores (`GET /concepts/ignored`). */
    listIgnored() {
      return client.request("GET /concepts/ignored", {});
    },

    /** Hide a concept from the caller's lists; its marks stay (`PUT /concepts/{id}/ignore`). */
    async ignoreConcept(conceptId) {
      await client.request("PUT /concepts/{concept_id}/ignore", { path: { concept_id: conceptId } });
    },

    /** Hard-delete a concept the caller owns, with its marks and aliases (`DELETE /concepts/{id}`). */
    async deleteConcept(conceptId) {
      await client.request("DELETE /concepts/{concept_id}", { path: { concept_id: conceptId } });
    },

    /** Show an ignored concept in the caller's lists again (`DELETE /concepts/{id}/ignore`). */
    async unignoreConcept(conceptId) {
      await client.request("DELETE /concepts/{concept_id}/ignore", { path: { concept_id: conceptId } });
    },

    /** Shared and own aliases of a concept (`GET /concepts/{id}/aliases`). */
    listConceptAliases(conceptId) {
      return client.request("GET /concepts/{concept_id}/aliases", { path: { concept_id: conceptId } });
    },

    /** Add a private alias to a concept (`POST /concepts/{id}/aliases`). Throws CoreHttpError 409 when it exists. */
    addConceptAlias(conceptId, alias) {
      return client.request("POST /concepts/{concept_id}/aliases", { path: { concept_id: conceptId }, body: { alias } });
    },

    /** The caller's named lists in name order (`GET /v1/lists`). */
    listNamedLists() {
      return client.request("GET /v1/lists", {});
    },

    /** Creates an empty named list (`POST /v1/lists`); throws CoreHttpError 409 on a duplicate name, 422 on blank. */
    createNamedList(name) {
      return client.request("POST /v1/lists", { body: { name } });
    },

    /** The visible concepts of one list in label order (`GET /v1/lists/{id}/items`). Throws CoreHttpError 404 when not owned. */
    async listListItems(listId) {
      const reply = await client.request("GET /v1/lists/{list_id}/items", { path: { list_id: listId } });
      return reply.items;
    },

    /** Adds concepts to one list (`POST /v1/lists/{id}/concepts`); returns how many were added. */
    async addConceptsToList(listId, conceptIds) {
      const reply = await client.request("POST /v1/lists/{list_id}/concepts", {
        path: { list_id: listId },
        body: { concept_ids: conceptIds },
      });
      return reply.added;
    },

    /** Removes one concept from one list (`DELETE /v1/lists/{id}/concepts/{concept_id}`); throws CoreHttpError 404 when not owned. */
    async removeConceptFromList(listId, conceptId) {
      await client.request("DELETE /v1/lists/{list_id}/concepts/{concept_id}", {
        path: { list_id: listId, concept_id: conceptId },
      });
    },

    /** Deletes one list and its items (`DELETE /v1/lists/{id}`); courses made from it are kept. Throws CoreHttpError 404 when not owned. */
    async deleteNamedList(listId) {
      await client.request("DELETE /v1/lists/{list_id}", { path: { list_id: listId } });
    },

    /** Renames one list (`PATCH /v1/lists/{id}`); throws CoreHttpError 409 on a duplicate name, 404 when not owned, 422 on blank. */
    renameList(listId, name) {
      return client.request("PATCH /v1/lists/{list_id}", { path: { list_id: listId }, body: { name } });
    },

    /** Summary of a page: the cached one (200) or a queued job id (202) (`POST /summary`). */
    requestSummary(url, text) {
      return client.request("POST /summary", { body: { url, text } });
    },

    /** The cached summary of a page text, or null when none is cached (`GET /summary`, 404). */
    async cachedSummary(url, textSha256) {
      try {
        const res = await client.request("GET /summary", { query: { url, text_sha256: textSha256 } });
        return res.summary;
      } catch (err) {
        if (err instanceof CoreHttpError && err.status === 404) return null;
        throw err;
      }
    },

    /** The next cached joke (`GET /jokes/next`). Null when jokes are off or none is cached (404). */
    async nextJoke() {
      try {
        return await client.request("GET /jokes/next", {});
      } catch (err) {
        if (err instanceof CoreHttpError && err.status === 404) return null;
        throw err;
      }
    },

    /** The enabled joke sources, in list order (`GET /jokes/sources`). */
    listJokeSources() {
      return client.request("GET /jokes/sources", {});
    },
  };
}
