/** Contract v2 types shared by the local and cloud call paths. Hand-written narrowing, no schema library. */

export type EngineName = "local" | "cloud";
export type CloudKind = "anthropic" | "openai";

/** One image of a request: MIME type and base64 payload, without a data: prefix. */
export type NeutralImage = { media_type: string; base64: string };

/** Token counts one answer reports, and the model that produced them. */
export type NeutralUsage = { input_tokens: number; output_tokens: number; model: string };

export type NeutralRequest = {
  v: 2;
  target: EngineName;
  task_class: string;
  system: string;
  user: string;
  images: NeutralImage[];
  /** null means the provider default; the field is then left out of the wire body. */
  temperature: number | null;
  max_tokens: number;
};

export type NeutralResult = {
  v: 2;
  engine: EngineName;
  text: string;
  /** null when the engine did not report token counts. */
  usage: NeutralUsage | null;
};

/** True for a plain JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One image as the core sends it on the wire: the base64 payload under the key data. */
type WireImage = { media_type: string; data: string };

function isWireImage(value: unknown): value is WireImage {
  return isRecord(value) && typeof value.media_type === "string" && typeof value.data === "string";
}

/**
 * Parses a request text. Returns null for invalid JSON, a v other than 2, a target other than
 * local or cloud, or any field of the wrong type. Unknown extra keys are dropped.
 */
export function parseNeutralRequest(text: string): NeutralRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { v, target, task_class, system, user, images, temperature, max_tokens } = parsed;
  if (v !== 2) return null;
  if (target !== "local" && target !== "cloud") return null;
  if (typeof task_class !== "string" || typeof system !== "string" || typeof user !== "string") return null;
  if (!Array.isArray(images) || !images.every(isWireImage)) return null;
  if (temperature !== null && typeof temperature !== "number") return null;
  if (typeof max_tokens !== "number") return null;
  return {
    v: 2,
    target,
    task_class,
    system,
    user,
    images: images.map((image): NeutralImage => ({ media_type: image.media_type, base64: image.data })),
    temperature,
    max_tokens,
  };
}
