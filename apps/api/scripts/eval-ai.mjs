#!/usr/bin/env node
/**
 * Runs the AI task evaluation suite (ADR-021) against the provider configured in .env.
 * Manual only — every case is a real, billed model call. Run after changing a prompt, schema,
 * model or provider:   pnpm --filter @hrm/api eval:ai [task-id ...]
 *
 * Exits non-zero when any case fails, so a prompt change can be compared before and after.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { wrapUntrusted } from '@hrm/business-rules';
import { loadConfig } from '../dist/src/config/env.schema.js';
import { createAiProvider } from '../dist/src/modules/ai/ai.module.js';
import { failedChecks, parseEvalFile } from '../dist/src/modules/ai-tasks/evals.js';
import { toModelSchema } from '../dist/src/modules/ai-tasks/model-schema.js';
import { TASKS } from '../dist/src/modules/ai-tasks/tasks.js';

const dir = fileURLToPath(new URL('../evals/', import.meta.url));
const only = new Set(process.argv.slice(2));
const provider = createAiProvider(loadConfig());
if (!provider.enabled) {
  console.error('No AI provider is configured (AI_PROVIDER). Nothing to evaluate.');
  process.exit(1);
}
console.log(`Provider ${provider.id}, model ${provider.model ?? '?'}\n`);

let passed = 0;
let failed = 0;
let inputTokens = 0;
let outputTokens = 0;
for (const task of Object.values(TASKS)) {
  if (only.size && !only.has(task.id)) continue;
  const file = readdirSync(dir).find((f) => f === `${task.id}.jsonl`);
  if (!file) continue;
  const cases = parseEvalFile(readFileSync(dir + file, 'utf8'));
  console.log(`${task.id} (${task.promptVersion})`);
  for (const c of cases) {
    const content = [
      ...(c.context ? [{ type: 'text', text: c.context }] : []),
      { type: 'text', text: wrapUntrusted('material', c.input) },
    ];
    let failures;
    try {
      const r = await provider.extract({
        system: task.system,
        content,
        schema: toModelSchema(task.output),
        schemaName: task.id.replace(/[^a-zA-Z0-9_-]/g, '_'),
        effort: task.effort,
        maxOutputTokens: task.maxOutputTokens,
      });
      inputTokens += r.usage.inputTokens;
      outputTokens += r.usage.outputTokens;
      if (r.stop !== 'END') failures = [`stopped: ${r.stop}`];
      else {
        const parsed = task.output.safeParse(r.output);
        failures = parsed.success
          ? failedChecks(parsed.data, c.expect)
          : [`outside the schema: ${parsed.error.message}`];
      }
    } catch (err) {
      failures = [`error: ${err.message}`];
    }
    if (failures.length) {
      failed += 1;
      console.log(`  ✗ ${c.id}`);
      for (const f of failures) console.log(`      ${f}`);
    } else {
      passed += 1;
      console.log(`  ✓ ${c.id}`);
    }
  }
}
console.log(
  `\n${String(passed)} passed, ${String(failed)} failed — ${String(inputTokens)} input / ${String(outputTokens)} output tokens`,
);
process.exit(failed ? 1 : 0);
