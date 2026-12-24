/**
 * Core client calls for the knowledge graph: scan of a page, graph reads and concept choices. Each
 * function takes the CoreClient and goes through its one request path (auth, timeout, error mapping).
 */

import type { CoreClient } from "./coreClient";
import type { Schemas } from "./generated/coreApi";

/**
 * Page the `scan.graph` job reads: its key (URL without fragment), URL, title and text, and the part it is:
 * `partIndex` counts from 0 of `partTotal` parts of the same page text.
 */
export interface ScanGraphInput {
  pageKey: string;
  url: string;
  title: string;
  text: string;
  partIndex: number;
  partTotal: number;
}

/** Graph reads: answers of `GET /v1/graph/*`, typed from the generated contract. */
export type GraphTopicOut = Schemas["GraphTopicOut"];
export type GraphPageOut = Schemas["GraphPageOut"];
export type GraphConceptOut = Schemas["GraphConceptOut"];

/** Queue `scan.graph` for one page (its key, URL, title and text); returns the job id. */
export function scanGraph(client: CoreClient, input: ScanGraphInput): Promise<number> {
  const payload = {
    page_key: input.pageKey,
    url: input.url,
    title: input.title,
    text: input.text,
    part_index: input.partIndex,
    part_total: input.partTotal,
  };
  return client.enqueueKind("scan.graph", JSON.stringify(payload));
}

/** Topic tree of the caller's knowledge graph (`GET /v1/graph/topics`). */
export function graphTopics(client: CoreClient): Promise<GraphTopicOut[]> {
  return client.request("GET /v1/graph/topics", {});
}

/** Graph view of one page by its page key (`GET /v1/graph/pages`). Throws CoreHttpError (404) when unknown. */
export function graphPage(client: CoreClient, pageKey: string): Promise<GraphPageOut> {
  return client.request("GET /v1/graph/pages", {
    query: { page_key: pageKey },
  });
}

/** Detail of one concept (`GET /v1/graph/concepts/{concept_id}`). Throws CoreHttpError (404) when unknown. */
export function graphConcept(client: CoreClient, conceptId: number): Promise<GraphConceptOut> {
  return client.request("GET /v1/graph/concepts/{concept_id}", {
    path: { concept_id: conceptId },
  });
}

/** Remember the concept the caller picked for a written word in a topic. */
export async function chooseConcept(
  client: CoreClient,
  topicId: number,
  word: string,
  conceptId: number,
): Promise<void> {
  await client.request("POST /scan/choice", {
    body: { topic_id: topicId, word, concept_id: conceptId },
  });
}

/** Move a written word from one concept to another and teach the alias. */
export async function reassignConcept(
  client: CoreClient,
  topicId: number,
  word: string,
  fromConceptId: number,
  toConceptId: number,
): Promise<void> {
  await client.request("POST /scan/reassign", {
    body: {
      topic_id: topicId,
      word,
      from_concept_id: fromConceptId,
      to_concept_id: toConceptId,
    },
  });
}
