/**
 * Evaluation suite for the AI tasks (ADR-021). Cases live in `apps/api/evals/<task id>.jsonl`, one
 * JSON object per line. They are run by hand against a real provider with
 * `pnpm --filter @hrm/api eval:ai` (it costs tokens); CI only checks that the cases are well
 * formed and refer to fields the task really returns.
 */

export interface EvalCheck {
  /** Top-level field of the task output. */
  path: string;
  equals?: string | number | boolean;
  oneOf?: (string | number)[];
  /** String contains / array has an element containing this text (case-insensitive). */
  includes?: string;
  /** The field, serialized, must not contain this text (case-insensitive). */
  excludes?: string;
  isNull?: boolean;
  minItems?: number;
  maxItems?: number;
}

export interface EvalCase {
  id: string;
  /** Trusted context sent before the data (e.g. the category list). */
  context?: string;
  /** The material, sent inside <untrusted_data>. */
  input: string;
  expect: EvalCheck[];
}

const CHECK_KEYS = new Set([
  'path',
  'equals',
  'oneOf',
  'includes',
  'excludes',
  'isNull',
  'minItems',
  'maxItems',
]);

/** Parses a .jsonl file; throws with the line number on malformed cases. */
export function parseEvalFile(text: string): EvalCase[] {
  return text
    .split(/\r?\n/)
    .map((line, i) => ({ line: line.trim(), n: i + 1 }))
    .filter(({ line }) => line && !line.startsWith('//'))
    .map(({ line, n }) => {
      let c: unknown;
      try {
        c = JSON.parse(line);
      } catch {
        throw new Error(`line ${String(n)}: not JSON`);
      }
      const v = c as Partial<EvalCase>;
      if (typeof v.id !== 'string' || typeof v.input !== 'string' || !Array.isArray(v.expect))
        throw new Error(`line ${String(n)}: needs id, input and expect[]`);
      if (v.context !== undefined && typeof v.context !== 'string')
        throw new Error(`line ${String(n)}: context must be text`);
      for (const check of v.expect) {
        if (typeof check.path !== 'string')
          throw new Error(`line ${String(n)}: check without path`);
        const extra = Object.keys(check).filter((k) => !CHECK_KEYS.has(k));
        if (extra.length) throw new Error(`line ${String(n)}: unknown check ${extra.join(', ')}`);
        if (Object.keys(check).length < 2) throw new Error(`line ${String(n)}: empty check`);
      }
      return v as EvalCase;
    });
}

const lower = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v)).toLowerCase();

/** Failed checks for one output (empty when the case passes). */
export function failedChecks(output: Record<string, unknown>, checks: EvalCheck[]): string[] {
  const failures: string[] = [];
  for (const c of checks) {
    const v = output[c.path];
    const fail = (what: string) => failures.push(`${c.path}: ${what} (got ${JSON.stringify(v)})`);
    if (c.isNull !== undefined && (v === null) !== c.isNull)
      fail(c.isNull ? 'expected null' : 'expected a value');
    if (c.equals !== undefined && v !== c.equals) fail(`expected ${JSON.stringify(c.equals)}`);
    if (c.oneOf && !c.oneOf.includes(v as string | number))
      fail(`expected one of ${JSON.stringify(c.oneOf)}`);
    if (c.includes !== undefined) {
      const needle = c.includes.toLowerCase();
      const ok = Array.isArray(v)
        ? v.some((x) => lower(x).includes(needle))
        : typeof v === 'string' && v.toLowerCase().includes(needle);
      if (!ok) fail(`expected to include "${c.includes}"`);
    }
    if (c.excludes !== undefined && v !== undefined && lower(v).includes(c.excludes.toLowerCase()))
      fail(`must not include "${c.excludes}"`);
    if (c.minItems !== undefined && (!Array.isArray(v) || v.length < c.minItems))
      fail(`expected at least ${String(c.minItems)} items`);
    if (c.maxItems !== undefined && (!Array.isArray(v) || v.length > c.maxItems))
      fail(`expected at most ${String(c.maxItems)} items`);
  }
  return failures;
}
