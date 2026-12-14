/**
 * AI platform rules (Phase 12a, ADR-020): PII redaction, chunking, rank fusion, cost and limits.
 * Pure functions, no I/O, so the guardrails are testable without a provider.
 */
import { Decimal } from './money.js';

// ---------------------------------------------------------------------------------- redaction

export interface RedactionResult {
  text: string;
  /** Number of values masked. */
  redactions: number;
}

/** Luhn check for card-like numbers (digits only). */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
/** 13–19 digits, optionally grouped by spaces or dashes (card numbers). */
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;
/** 12 digits in groups of four (Aadhaar-like), or 12 contiguous digits. */
const TWELVE = /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g;
/** Indian mobile numbers, with or without +91 / 0. */
const PHONE = /(?:\+91[ -]?|\b0)?\b[6-9]\d{4}[ -]?\d{5}\b/g;
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/g;
const IFSC = /\b[A-Z]{4}0[A-Z0-9]{6}\b/g;
/** Long digit runs (bank accounts, policy numbers). 8-digit dates and amounts stay readable. */
const LONG_NUMBER = /\b\d{9,18}\b/g;

/**
 * Masks personal identifiers before text is sent to an AI provider. Deterministic, so the same
 * input always produces the same prompt (required for an append-only conversation history).
 * Names are deliberately kept: answers about "my manager" or "my team" need them.
 */
export function redactPii(input: string): RedactionResult {
  let redactions = 0;
  const mask =
    (label: string, test?: (m: string) => boolean) =>
    (m: string): string => {
      if (test && !test(m)) return m;
      redactions++;
      return `[${label}]`;
    };
  const text = input
    .replace(EMAIL, mask('EMAIL'))
    .replace(
      CARD,
      mask('CARD', (m) => {
        const digits = m.replace(/\D/g, '');
        return digits.length >= 13 && passesLuhn(digits);
      }),
    )
    .replace(TWELVE, mask('ID-NUMBER'))
    .replace(PHONE, mask('PHONE'))
    .replace(PAN, mask('PAN'))
    .replace(IFSC, mask('IFSC'))
    .replace(LONG_NUMBER, mask('NUMBER'));
  return { text, redactions };
}

// ---------------------------------------------------------------------------------- prompt safety

/**
 * Wraps content that did not come from the system (documents, tool output) so the model treats it
 * as data. Anything that could close or open the wrapper inside the content is neutralised.
 */
export function wrapUntrusted(source: string, content: string): string {
  const neutral = (s: string) => s.replace(/<(\/?)\s*untrusted_data/gi, '‹$1untrusted_data');
  const label = source.replace(/["<>\r\n]/g, ' ').slice(0, 120);
  return `<untrusted_data source="${label}">\n${neutral(content)}\n</untrusted_data>`;
}

// ---------------------------------------------------------------------------------- chunking

export interface ChunkOptions {
  /** Target maximum characters per chunk. */
  size?: number;
  /** Characters repeated from the end of the previous chunk. */
  overlap?: number;
  /** Safety cap on the number of chunks per source. */
  maxChunks?: number;
}

/** Splits text into overlapping chunks on paragraph, then sentence, then word boundaries. */
export function chunkText(input: string, options: ChunkOptions = {}): string[] {
  const size = options.size ?? 1200;
  const overlap = Math.min(options.overlap ?? 200, Math.floor(size / 2));
  const maxChunks = options.maxChunks ?? 400;
  const text = input
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return [];

  // Pieces no longer than `size`: paragraphs, split further by sentence or by word when needed.
  const pieces: string[] = [];
  const pushLong = (s: string) => {
    let rest = s.trim();
    while (rest.length > size) {
      const window = rest.slice(0, size);
      const cut = Math.max(
        window.lastIndexOf('. '),
        window.lastIndexOf('\n'),
        window.lastIndexOf(' '),
      );
      const at = cut > size / 3 ? cut + 1 : size;
      pieces.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) pieces.push(rest);
  };
  for (const para of text.split(/\n\s*\n/)) pushLong(para);

  const chunks: string[] = [];
  let current = '';
  const tail = (s: string) => {
    if (overlap <= 0 || s.length <= overlap) return overlap > 0 ? s : '';
    const t = s.slice(-overlap);
    const space = t.indexOf(' ');
    return space >= 0 ? t.slice(space + 1) : t;
  };
  for (const piece of pieces) {
    const joined = current ? `${current}\n\n${piece}` : piece;
    if (joined.length <= size) {
      current = joined;
      continue;
    }
    if (current) chunks.push(current);
    const carry = current ? tail(current) : '';
    current = carry && carry.length + piece.length + 2 <= size ? `${carry}\n\n${piece}` : piece;
    if (chunks.length >= maxChunks) break;
  }
  if (current && chunks.length < maxChunks) chunks.push(current);
  return chunks;
}

// ---------------------------------------------------------------------------------- retrieval

/**
 * Reciprocal rank fusion: merges ranked id lists (e.g. full-text and vector results) into one
 * ranking. `k` dampens the advantage of top positions (60 is the value from the original paper).
 */
export function reciprocalRankFusion(lists: readonly (readonly string[])[], k = 60): string[] {
  const score = new Map<string, number>();
  for (const list of lists)
    list.forEach((id, rank) => score.set(id, (score.get(id) ?? 0) + 1 / (k + rank + 1)));
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([id]) => id);
}

// ---------------------------------------------------------------------------------- cost & limits

export interface AiTokenCounts {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
}

/** Prices per million tokens, as decimal strings from configuration. */
export interface AiPrices {
  inputPerMTok?: string | null;
  outputPerMTok?: string | null;
  cacheWritePerMTok?: string | null;
  cacheReadPerMTok?: string | null;
}

/**
 * Cost of one call, rounded to 6 decimal places. `null` when input or output prices are not
 * configured (prices are deployment configuration, never hard-coded). Cache prices fall back to
 * the input price.
 */
export function aiCost(tokens: AiTokenCounts, prices: AiPrices): Decimal | null {
  if (!prices.inputPerMTok || !prices.outputPerMTok) return null;
  const input = new Decimal(prices.inputPerMTok);
  const perToken = (p: string | null | undefined, fallback: Decimal) =>
    (p ? new Decimal(p) : fallback).div(1_000_000);
  return perToken(prices.inputPerMTok, input)
    .mul(tokens.inputTokens)
    .add(perToken(prices.outputPerMTok, input).mul(tokens.outputTokens))
    .add(perToken(prices.cacheWritePerMTok, input).mul(tokens.cacheWriteTokens ?? 0))
    .add(perToken(prices.cacheReadPerMTok, input).mul(tokens.cacheReadTokens ?? 0))
    .toDecimalPlaces(6);
}

/** Embedding cost: `null` when no embedding price is configured. */
export function aiEmbeddingCost(tokens: number, pricePerMTok?: string | null): Decimal | null {
  if (!pricePerMTok) return null;
  return new Decimal(pricePerMTok).div(1_000_000).mul(tokens).toDecimalPlaces(6);
}

export type AiLimitHit = 'DAILY_MESSAGES' | 'MONTHLY_TOKENS';

/** Which configured limit (if any) blocks the next call. */
export function aiLimitHit(usage: {
  messagesToday: number;
  dailyMessageLimit: number | null;
  tokensThisMonth: number;
  monthlyTokenLimit: number | null;
}): AiLimitHit | null {
  if (usage.dailyMessageLimit !== null && usage.messagesToday >= usage.dailyMessageLimit)
    return 'DAILY_MESSAGES';
  if (usage.monthlyTokenLimit !== null && usage.tokensThisMonth >= usage.monthlyTokenLimit)
    return 'MONTHLY_TOKENS';
  return null;
}

// ---------------------------------------------------------------------------------- contact details

/** Phone numbers in any common international layout (10–15 digits). */
const ANY_PHONE = /(?:\+\d{1,3}[ .-]?)?(?:\(\d{1,4}\)[ .-]?)?\d[\d .-]{7,16}\d/g;
const phoneDigits = (m: string) => m.replace(/\D/g, '').length;

/**
 * The first e-mail address and phone number in a document (résumés): found locally so they
 * never have to be sent to an AI provider (ADR-021).
 */
export function findContactDetails(text: string): { email: string | null; phone: string | null } {
  const email = new RegExp(EMAIL.source, 'i').exec(text)?.[0] ?? null;
  const phone =
    [...text.matchAll(ANY_PHONE)]
      .map((m) => m[0].trim())
      .find((m) => phoneDigits(m) >= 10 && phoneDigits(m) <= 15) ?? null;
  return { email: email?.toLowerCase() ?? null, phone };
}

/** `redactPii` plus phone numbers in any international layout. */
export function maskContactDetails(text: string): string {
  const phones = text.replace(ANY_PHONE, (m) =>
    phoneDigits(m) >= 10 && phoneDigits(m) <= 15 ? '[PHONE]' : m,
  );
  return redactPii(phones).text;
}
