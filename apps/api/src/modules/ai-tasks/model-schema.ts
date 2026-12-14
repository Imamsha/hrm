import { z } from 'zod';

/**
 * Structured outputs accept a subset of JSON Schema (ADR-021). The full Zod schema stays the
 * source of truth and re-validates every answer; the provider receives this simplified copy:
 *
 * - no length, numeric or pattern constraints, and `minItems` of at most 1;
 * - only the string formats providers support;
 * - every object closed (`additionalProperties: false`) with every property required.
 *   Optional values must be modelled as `.nullable()` in the Zod schema.
 */
const DROPPED = new Set([
  '$schema',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'maxItems',
  'pattern',
  'minProperties',
  'maxProperties',
]);
const FORMATS = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'uri',
  'ipv4',
  'ipv6',
  'uuid',
]);

type Json = Record<string, unknown>;

function simplify(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(simplify);
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [k, v] of Object.entries(node as Json)) {
    if (DROPPED.has(k)) continue;
    if (k === 'format' && (typeof v !== 'string' || !FORMATS.has(v))) continue;
    if (k === 'minItems') {
      if (typeof v === 'number' && v >= 1) out.minItems = 1;
      continue;
    }
    out[k] = simplify(v);
  }
  if (out.type === 'object' || out.properties) {
    out.additionalProperties = false;
    out.required = Object.keys((out.properties as Json | undefined) ?? {});
  }
  return out;
}

export function toModelSchema(schema: z.ZodType): Json {
  return simplify(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' })) as Json;
}

/**
 * Problems a provider would reject, for the contract test: unsupported keywords, open objects,
 * `anyOf` mixed with `type`/`properties`, and too many unions.
 */
export function modelSchemaProblems(schema: Json): string[] {
  const problems: string[] = [];
  let unions = 0;
  const visit = (node: unknown, path: string) => {
    if (Array.isArray(node)) {
      node.forEach((n, i) => {
        visit(n, `${path}[${String(i)}]`);
      });
      return;
    }
    if (!node || typeof node !== 'object') return;
    const n = node as Json;
    for (const k of Object.keys(n)) {
      if (DROPPED.has(k)) problems.push(`${path}: unsupported "${k}"`);
      if (k === 'oneOf' || k === 'not') problems.push(`${path}: unsupported "${k}"`);
    }
    if (typeof n.format === 'string' && !FORMATS.has(n.format))
      problems.push(`${path}: unsupported format "${n.format}"`);
    if (typeof n.minItems === 'number' && n.minItems > 1)
      problems.push(`${path}: minItems above 1`);
    if (n.type === 'object' || n.properties) {
      if (n.additionalProperties !== false) problems.push(`${path}: object not closed`);
      const props = Object.keys((n.properties as Json | undefined) ?? {});
      const req = (n.required as string[] | undefined) ?? [];
      if (props.some((p) => !req.includes(p))) problems.push(`${path}: optional property`);
    }
    if (n.anyOf) {
      unions++;
      if (n.type || n.properties) problems.push(`${path}: anyOf next to type/properties`);
    }
    if (Array.isArray(n.type)) unions++;
    for (const [k, v] of Object.entries(n)) visit(v, `${path}.${k}`);
  };
  visit(schema, '$');
  if (unions > 16) problems.push(`$: ${String(unions)} unions (at most 16)`);
  return problems;
}
