/** HTTP client for the local kata core: health, jobs, marks. Every call has a timeout. */

import type {
  BlockState,
  ConceptListRow,
  ConceptMark,
  ConceptMarkState,
  ConceptSortField,
  ConceptSortOrder,
  LessonCheckResult,
  MarkRow,
  ReviewArea,
  ReviewConcept,
  ReviewConceptFilter,
  ReviewFilter,
  ScanChunkHead,
  ScanClassification,
  ScanExtractInput,
  TopicOverview,
} from "./coreClientTypes";
import { coursesApi, type CoursesApi } from "./coreClientCourses";
import { modelhostApi, type ModelhostApi } from "./coreClientModelhost";
import { libraryApi, type LibraryApi } from "./coreClientLibrary";
import { getClassification, topicOverview } from "./coreClientConcepts";
import * as marks from "./coreClientMarks";
export * from "./coreClientErrors";
export { courseErrorText } from "./coreClientCourses";
export type { CourseProgress, ProgressSaved } from "./coreClientCourses";
export type {
  MarkRow,
  ConceptMark,
  ConceptMarkState,
  ScanTopicCandidate,
  ScanClassification,
  ScanConceptCandidate,
  ScanConceptItem,
  ScanBlockOutput,
  ScanChunkHead,
  ScanExtractInput,
  TopicOverview,
  LessonCheckResult,
  ProgressDoc,
  CourseSummary,
  CourseListMeta,
  CourseAccepted,
  ReviewArea,
  ReviewConcept,
  ReviewConceptFilter,
  ReviewCounts,
  ReviewFilter,
  ReviewOrder,
  ReviewSort,
  ReviewTopic,
  BlockState,
  ConceptAlias,
  ConceptListRow,
  ConceptSortField,
  ConceptSortOrder,
  IgnoredConcept,
  Joke,
  JokeSource,
  NamedList,
  SummaryReply,
} from "./coreClientTypes";

import {
  CoreTransport,
  type CoreClientOptions,
  type HealthReport,
  type RequestOptions,
  type RouteArgs,
} from "./coreClientTransport";
import type { Routes, Schemas } from "./generated/coreApi";
export type {
  BearerSource,
  CoreClientOptions,
  HealthReport,
} from "./coreClientTransport";

/** Answer of `GET /jobs/{id}`. `topic` and `known` are null until the job has a result. */
export type JobStatus = Schemas["JobStatusResponse"];

/** Output of a finished modelhost job (`ok` and `text` are required, `capabilities` optional). */
export interface ModelhostOutput {
  ok: boolean;
  text: string;
  capabilities?: Record<string, unknown>;
}

/**
 * One provider's outcome in a failed modelhost job (e.g. provider "ollama", outcome "timeout").
 * rule and found_in are set only for a secret block and only with a value from the fixed vocabularies.
 */
export type ModelhostFailureDetail = Schemas["ProviderOutcome"];

/**
 * A failed modelhost job: reason is the fixed failure code the core stored (e.g. relay_offline), or null when none.
 * detail lists the per-provider outcomes the core stored; empty when absent.
 */
export interface ModelhostFailure {
  failed: true;
  reason: string | null;
  detail: ModelhostFailureDetail[];
}

/** Engine named by a `modelhost.use` job. */
export type ModelhostEngine = "ollama" | "strata" | "none";

/** Page the `scan.graph` job reads: its key (URL without fragment), URL, title and text. */
export interface ScanGraphInput {
  pageKey: string;
  url: string;
  title: string;
  text: string;
}

/** Graph reads: answers of `GET /v1/graph/*`, typed from the generated contract. */
export type GraphTopicOut = Schemas["GraphTopicOut"];
export type GraphPageOut = Schemas["GraphPageOut"];
export type GraphConceptOut = Schemas["GraphConceptOut"];

export class CoreClient {
  private readonly transport: CoreTransport;
  /** Course calls (list, create, regenerate, delete, progress), through this client's request path. */
  readonly courses: CoursesApi;
  /** Concept library calls (ignore, aliases, lists, summary, jokes), through this client's request path. */
  readonly library: LibraryApi;
  /** Local model host calls (queue its jobs, read the result), through this client's request path. */
  readonly modelhost: ModelhostApi;

  constructor(opts: CoreClientOptions) {
    this.transport = new CoreTransport(opts);
    this.courses = coursesApi(this);
    this.library = libraryApi(this);
    this.modelhost = modelhostApi(this);
  }

  /** Checks that `baseUrl` is a kata core (unauthenticated `GET /v1/health/deep`); see CoreTransport.probe. */
  probe(): Promise<HealthReport> {
    return this.transport.probe();
  }

  /** Queue a tagging job for `payload`; returns the job id. */
  async enqueue(payload: string): Promise<number> {
    const res = await this.request("POST /jobs", { body: { payload } });
    return res.id;
  }

  /** Queue a modelhost job of `kind` with a JSON `payload`; returns the job id. Throws CoreHttpError (422) when refused. */
  private async enqueueKind(kind: string, payload: string): Promise<number> {
    const res = await this.request("POST /jobs", { body: { payload, kind } });
    return res.id;
  }

  /** Status of one of the caller's jobs. */
  jobStatus(id: number): Promise<JobStatus> {
    return marks.jobStatus(this, id);
  }

  /** Mark a topic as known. */
  setKnown(topicId: number): Promise<void> {
    return marks.setKnown(this, topicId);
  }

  /** All marks of the caller. */
  listMarks(): Promise<MarkRow[]> {
    return marks.listMarks(this);
  }

  /** All concept marks of the caller. */
  listConceptMarks(): Promise<ConceptMark[]> {
    return marks.listConceptMarks(this);
  }

  /** Set the state of one concept mark; `evidence` is optional free text. */
  setConceptMark(
    conceptId: number,
    state: ConceptMarkState,
    evidence = "",
  ): Promise<ConceptMark> {
    return marks.setConceptMark(this, conceptId, state, evidence);
  }

  /** Area > topic tree of the caller's concepts that match the filter, with state counts (`GET /v1/review/tree`). */
  reviewTree(filter: ReviewFilter = {}): Promise<ReviewArea[]> {
    return marks.reviewTree(this, filter);
  }

  /** The caller's concepts that match the filter, in the given sort and order (`GET /v1/review/concepts`). */
  reviewConcepts(filter: ReviewConceptFilter = {}): Promise<ReviewConcept[]> {
    return marks.reviewConcepts(this, filter);
  }

  /** Check which of the given concepts the caller knows; results come in input order. */
  lessonCheck(conceptIds: number[]): Promise<LessonCheckResult[]> {
    return marks.lessonCheck(this, conceptIds);
  }

  /** Queue `scan.classify` for a page from its chunk heads (`page_key` is its URL without fragment); returns the job id. */
  scanClassify(
    pageKey: string,
    chunks: ScanChunkHead[],
    taxonomy: string,
  ): Promise<number> {
    return this.enqueueKind(
      "scan.classify",
      JSON.stringify({ page_key: pageKey, chunks, taxonomy }),
    );
  }

  /** Queue `scan.extract` for the blocks of one topic; returns the job id. */
  scanExtract(input: ScanExtractInput): Promise<number> {
    const payload = {
      area_id: input.areaId,
      topic_id: input.topicId,
      page_key: input.pageKey,
      blocks: input.blocks.map((block) => ({
        id: block.id,
        text: block.text,
        block_hash: block.blockHash,
      })),
      area: input.area,
      topic: input.topic,
      known: input.known,
    };
    return this.enqueueKind("scan.extract", JSON.stringify(payload));
  }

  /** Queue `scan.graph` for one page (its key, URL, title and text); returns the job id. */
  scanGraph(input: ScanGraphInput): Promise<number> {
    const payload = {
      page_key: input.pageKey,
      url: input.url,
      title: input.title,
      text: input.text,
    };
    return this.enqueueKind("scan.graph", JSON.stringify(payload));
  }

  /** Topic tree of the caller's knowledge graph (`GET /v1/graph/topics`). */
  graphTopics(): Promise<GraphTopicOut[]> {
    return this.request("GET /v1/graph/topics", {});
  }

  /** Graph view of one page by its page key (`GET /v1/graph/pages`). Throws CoreHttpError (404) when unknown. */
  graphPage(pageKey: string): Promise<GraphPageOut> {
    return this.request("GET /v1/graph/pages", {
      query: { page_key: pageKey },
    });
  }

  /** Detail of one concept (`GET /v1/graph/concepts/{concept_id}`). Throws CoreHttpError (404) when unknown. */
  graphConcept(conceptId: number): Promise<GraphConceptOut> {
    return this.request("GET /v1/graph/concepts/{concept_id}", {
      path: { concept_id: conceptId },
    });
  }

  /** The stored classification of a page, or null when the core has none (404). */
  getClassification(pageKey: string): Promise<ScanClassification | null> {
    return getClassification(this, pageKey);
  }

  /** Remember the concept the caller picked for a written word in a topic. */
  async chooseConcept(
    topicId: number,
    word: string,
    conceptId: number,
  ): Promise<void> {
    await this.request("POST /scan/choice", {
      body: { topic_id: topicId, word, concept_id: conceptId },
    });
  }

  /** Move a written word from one concept to another and teach the alias. */
  async reassignConcept(
    topicId: number,
    word: string,
    fromConceptId: number,
    toConceptId: number,
  ): Promise<void> {
    await this.request("POST /scan/reassign", {
      body: {
        topic_id: topicId,
        word,
        from_concept_id: fromConceptId,
        to_concept_id: toConceptId,
      },
    });
  }

  /** Undo one concept merge by its merge id (`POST /concepts/merges/{id}/undo`). */
  async undoConceptMerge(mergeId: number): Promise<void> {
    await this.request("POST /concepts/merges/{merge_id}/undo", {
      path: { merge_id: mergeId },
    });
  }

  /** Concept counts and concept list of one topic. */
  topicOverview(topicId: number): Promise<TopicOverview> {
    return topicOverview(this, topicId);
  }

  /** Visible concepts the caller does not ignore, sorted (`GET /concepts/sorted`). */
  sortedConcepts(
    sort: ConceptSortField = "name",
    order: ConceptSortOrder = "asc",
  ) {
    return this.request("GET /concepts/sorted", { query: { sort, order } });
  }

  /** Derived state of a block of concepts from the caller's marks (`POST /concepts/block-state`). */
  blockState(conceptIds: number[]): Promise<BlockState> {
    return marks.blockState(this, conceptIds);
  }

  /** The one request path; public so coreClientTracks.ts can call it. Typed form: `request("GET /v1/x/{id}", { path, query, body }, opts)`. */
  request<K extends keyof Routes>(
    route: K,
    args: RouteArgs<K>,
    opts?: RequestOptions,
  ): Promise<Routes[K]["response"]> {
    return this.transport.request(route, args, opts);
  }

  /** Like `request`, but a non-2xx answer comes back as its status; see CoreTransport.requestStatus. */
  requestStatus<K extends keyof Routes>(
    route: K,
    args: RouteArgs<K>,
  ): Promise<{ status: number; body?: Routes[K]["response"] }> {
    return this.transport.requestStatus(route, args);
  }
}
