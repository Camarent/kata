/**
 * Core client calls for concepts and scanned pages. Each function takes the CoreClient and goes
 * through its one request path (auth, timeout, error mapping).
 */

import type { CoreClient } from "./coreClient";
import { CoreHttpError } from "./coreClientErrors";
import type { PageMarks, ScanClassification, TopicOverview } from "./coreClientTypes";

/** The stored classification of a page, or null when the core has none (404). */
export async function getClassification(client: CoreClient, pageKey: string): Promise<ScanClassification | null> {
  try {
    return await client.request("GET /scan/classification", { query: { page_key: pageKey } });
  } catch (err) {
    if (err instanceof CoreHttpError && err.status === 404) return null;
    throw err;
  }
}

/** The stored marks of a scanned page, or null when the core has none (404). */
export async function getPageMarks(client: CoreClient, pageKey: string): Promise<PageMarks | null> {
  try {
    return await client.request("GET /scan/marks", { query: { page_key: pageKey } });
  } catch (err) {
    if (err instanceof CoreHttpError && err.status === 404) return null;
    throw err;
  }
}

/** Concept counts and concept list of one topic. */
export async function topicOverview(client: CoreClient, topicId: number): Promise<TopicOverview> {
  return client.request("GET /scan/overview", { query: { topic_id: topicId } });
}
