// Client secret guard: find likely secrets in text before it leaves the extension.
// Line-for-line port of core/kata_core/egress/scanner.py `scan`: same rules, same entropy
// threshold, same overlap and URL handling, same ordering. A finding carries the rule, its kind
// (the same value: each rule has one kind) and the offset, never the matched text. The offset is
// a code point index, as in Python, so text with non-BMP characters before a secret gives the same
// offset in both scanners.

export const SECRET_KINDS = [
  "aws_access_key",
  "github_token",
  "private_key",
  "password_assignment",
  "high_entropy",
] as const;

export type SecretKind = (typeof SECRET_KINDS)[number];

export function isSecretKind(value: unknown): value is SecretKind {
  return SECRET_KINDS.some((kind) => kind === value);
}

/** Where a secret was found in a blocked request: the instructions (system) or the page text (user). */
export const FOUND_IN_VALUES = ["system", "user"] as const;

export type FoundIn = (typeof FOUND_IN_VALUES)[number];

export function isFoundIn(value: unknown): value is FoundIn {
  return FOUND_IN_VALUES.some((where) => where === value);
}

export interface SecretFinding {
  readonly rule: SecretKind;
  readonly offset: number;
  readonly kind: SecretKind;
}

interface SecretRule {
  readonly kind: SecretKind;
  readonly pattern: RegExp;
  // 0: no entropy check.
  readonly minEntropy: number;
  // true: a match that lies wholly inside a URL span is not a finding.
  readonly skipInUrls: boolean;
}

type Span = readonly [start: number, end: number];

const ENTROPY_TOKEN = /[A-Za-z0-9+\/_=-]{20,}/g;

// A URL's scheme and authority (host) only: from the scheme up to the first `/`, `?` or `#`, or
// the first space or delimiter (quote, angle bracket, comma, semicolon, parenthesis, bracket,
// brace). The path, query and fragment are not part of the span, so a token there is scanned.
// Delimiters stop the span so JSON text after a URL is still scanned.
const URL_SPAN = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/?#"'<>,;()\[\]{}]*/g;

// The whole URL: from the scheme to the first space or delimiter. A match inside it but after the
// host span is in the path, query or fragment and needs URL_PATH_MIN_ENTROPY to be a finding.
const URL_EXTENT = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>,;()\[\]{}]*/g;

// Entropy floor (bits per character) for a high_entropy match inside a URL path, query or fragment.
// Readable slugs such as Wikipedia titles sit between 4.0 and 4.5; random tokens sit above 4.5.
const URL_PATH_MIN_ENTROPY = 4.5;

const RULES: readonly SecretRule[] = [
  {
    kind: "aws_access_key",
    pattern: /AKIA[0-9A-Z]{16}/g,
    minEntropy: 0,
    skipInUrls: false,
  },
  {
    kind: "github_token",
    pattern: /gh[pousr]_[A-Za-z0-9]{36}/g,
    minEntropy: 0,
    skipInUrls: false,
  },
  {
    kind: "private_key",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
    minEntropy: 0,
    skipInUrls: false,
  },
  {
    kind: "password_assignment",
    pattern: /password\s*[:=]\s*\S+/gi,
    minEntropy: 0,
    skipInUrls: false,
  },
  {
    kind: "high_entropy",
    pattern: ENTROPY_TOKEN,
    minEntropy: 4.0,
    skipInUrls: true,
  },
];

// Shannon entropy of `token` in bits per character.
function entropy(token: string): number {
  const counts = new Map<string, number>();
  for (const ch of token) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / token.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

function overlaps(span: Span, [lo, hi]: Span): boolean {
  return span[0] < hi && lo < span[1];
}

// Code point index of the UTF-16 index `start` in `text`, matching Python string indexes.
function codePointOffset(text: string, start: number): number {
  return Array.from(text.slice(0, start)).length;
}

function compareFindings(a: SecretFinding, b: SecretFinding): number {
  if (a.offset !== b.offset) return a.offset - b.offset;
  if (a.kind === b.kind) return 0;
  return a.kind < b.kind ? -1 : 1;
}

function within(span: Span, spans: readonly Span[]): boolean {
  return spans.some(([lo, hi]) => lo <= span[0] && span[1] <= hi);
}

// Entropy floor for a match of `rule` at [start, end). Null: the match lies wholly inside a URL
// span of a skipInUrls rule, so it is not a finding. Otherwise the floor in bits per character;
// 0 means no entropy check. Inside a URL extent (path, query, fragment) the floor is raised to
// URL_PATH_MIN_ENTROPY.
function minEntropyFor(
  rule: SecretRule,
  start: number,
  end: number,
  urlSpans: readonly Span[],
  urlExtents: readonly Span[],
): number | null {
  const span: Span = [start, end];
  if (!rule.skipInUrls) return rule.minEntropy;
  if (within(span, urlSpans)) return null;
  if (within(span, urlExtents)) {
    return Math.max(rule.minEntropy, URL_PATH_MIN_ENTROPY);
  }
  return rule.minEntropy;
}

// Findings in `text`, ordered by offset. Rules run in RULES order. A match that overlaps an
// earlier finding is dropped, so one secret reports once under the most specific rule.
export function scanSecrets(text: string): SecretFinding[] {
  const urlSpans: Span[] = [...text.matchAll(URL_SPAN)].map((m) => [
    m.index,
    m.index + m[0].length,
  ]);
  const urlExtents: Span[] = [...text.matchAll(URL_EXTENT)].map((m) => [
    m.index,
    m.index + m[0].length,
  ]);
  const claimed: Span[] = [];
  const findings: SecretFinding[] = [];
  for (const rule of RULES) {
    for (const match of text.matchAll(rule.pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      const span: Span = [start, end];
      const minEntropy = minEntropyFor(rule, start, end, urlSpans, urlExtents);
      if (minEntropy === null) continue;
      if (claimed.some((other) => overlaps(span, other))) continue;
      if (minEntropy > 0 && entropy(match[0]) < minEntropy) continue;
      claimed.push(span);
      findings.push({
        rule: rule.kind,
        offset: codePointOffset(text, start),
        kind: rule.kind,
      });
    }
  }
  return findings.sort(compareFindings);
}
