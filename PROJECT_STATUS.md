# Project status

_Last updated: 2026-12-14_

## Current phase

**Phase 12b — AI features in the modules and workforce insights: implemented and verified
locally, awaiting owner approval (not committed).** Design: [ADR-021](docs/architecture/ADR-021-ai-features.md).

- Phases 01–12a: approved and pushed (Phase 12a = `6d4d3ab`); CI not checked from this machine
  (no `gh` CLI).
- Owner decisions for 12b: everything in one phase; receipts and scanned documents read by the
  AI vision model; workforce insights aggregate-only.

**Next phase (after approval):** Phase 13 — analytics & reporting.

## Phase 12b verification (2026-12-14)

| Check                                                     | Result                                                                                                                                                                             |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run typecheck lint test build` (11 packages)  | ✅ 37/37 tasks (`--concurrency=2`; at full concurrency the web tests time out on this machine, alone they pass)                                                                    |
| `pnpm format:check`                                       | ✅ clean                                                                                                                                                                           |
| Unit/component tests                                      | ✅ API 136 · shared-types 3 · validation 100 · api-client 12 · design-tokens 38 · business-rules 134 · ui-web 12 · web 85 · mobile 8 (jest)                                        |
| Integration tests (real Postgres/Redis/S3/Mailpit)        | ✅ 175: 174 passed in the full run + the documents suite 6/6 after fixing a flaky test (below); 13 new for Phase 12b, AI provider = in-process OpenAI-compatible stub              |
| Migrations                                                | ✅ 16 applied to dev and test (`20261215000000_ai_features`: permission only, no tables)                                                                                           |
| Playwright E2E (production build + separate API on :3101) | ✅ 17 passed, 16 skipped by design, 1 timed out under load (hiring flow, 120 s; passes alone in 13 s). New: Workforce insights shows figures with no AI provider and no AI buttons |
| Evaluation suite against a real provider                  | ⏳ not run from this machine (no key): `pnpm --filter @hrm/api eval:ai`                                                                                                            |
| GitHub Actions                                            | ⏳ runs when Phase 12b is pushed                                                                                                                                                   |

## Phase 12b delivered

Every feature returns a **suggestion** that the person checks; nothing is saved until they save
it through the normal form. Buttons appear only when a provider is configured and the
organization has turned AI on. Every call counts toward the person's daily AI requests.

- **Recruitment:**
  - "Fill from a résumé" on _Add a candidate_: name, company, title, experience, location and
    skills. E-mail and phone are read on our side and never sent.
  - "Match notes" on an application: requirements shown and not shown, strengths and interview
    questions. **No score, ranking or recommendation.**
  - "Draft description with AI" on _New job opening_, in inclusive language.
- **Expenses:** "Fill from a receipt (AI)" on each claim item: photo or PDF → merchant, date,
  currency, amount, description and one of your categories, with warnings ("two totals").
- **Helpdesk:** "Suggest category and priority" when raising a ticket (confidential categories are
  never suggested); "Draft a reply" for agents, grounded in help articles and documents they may
  read, without internal notes.
- **Performance:** "Check my writing" on the overall review comment (vague, personality-based,
  biased or harsh wording, and a clearer version); "Suggest goals" on _New goal_.
- **Engagement:** "Find themes" in a closed survey's written answers, once it has its minimum
  number of responses. Only the answer text is sent; examples are paraphrased.
- **Workforce insights** (new page, owner/admin/HR admin, `ai.insights.read`): headcount,
  joiners, leavers, attrition, leave days per person, by department, hiring funnel and helpdesk
  times for a date range. **Works without AI.** Departments under 5 people are merged into
  "Other" and hidden if still too small. Optional "Explain these figures" AI summary from the
  aggregates only.
- **Evaluation suite:** 32 fictional golden cases across the ten tasks
  (`apps/api/evals/*.jsonl`), run by hand with `pnpm --filter @hrm/api eval:ai`; contract tests
  in CI.
- "Messages per day" is now "AI requests per person per day" (assistant + suggestions).

## Assumptions (recorded in ADR-021; the owner may override)

1. AI suggestions are never stored; only usage metering is kept.
2. Receipt images and scanned PDFs are sent to the provider unmasked (an image cannot be
   masked). PDFs with a text layer are sent as masked text.
3. Survey themes need a closed survey with at least its minimum group of responses.
4. Insights show one date range, by department only; more filters come with Phase 13.
5. Effort is low for reading/classifying tasks and medium for writing tasks.
6. Scanned PDFs need `AI_PROVIDER=anthropic`; with an OpenAI-compatible provider users are asked
   for a photo instead.

## Issues found and fixed during Phase 12b

1. **Flaky Phase 11a test:** `documents.int.test.ts` read the acceptance code as "the first
   six-digit number" in the e-mail. When a test organization's random name suffix was all digits
   (about 1 in 16 runs), it read the name. It now reads the code from its own line.
2. ADR-021 described insight inputs (overtime, absence) that were not built; corrected to what is
   computed.
3. Lint: needless initialisers in the providers' JSON parsing; a test helper's unbound method.

## Known issues and risks

1. **Payroll calculations must be validated by a qualified payroll professional before production
   use** (master rules). The engines are tested with fictional values only.
2. Payroll runs are calculated synchronously in one transaction (5-minute limit); very large
   organizations will need batched background calculation (BullMQ).
3. Arrears for a past month whose revision also started mid-month are approximated.
4. Receipts and documents are not malware-scanned yet (Phase 10/14).
5. Local Node is 22.13.1 (22.22+ or 24 LTS recommended); MinIO was replaced by RustFS.
6. Self-registered owners have no e-mail verification; there are no passkeys.
7. Reference pickers load at most 200 options.
8. Mobile has no payroll, recruitment, onboarding, expense, asset, performance, learning or
   engagement screens yet (Phase 14).
9. **Local machine:** with little free memory, the gate needs `--concurrency=2` and E2E needs
   `--workers=1` with a pre-started preview. Stopping a background `pnpm start` / `pnpm preview`
   can leave node holding the port. See `docs/TESTING_GUIDE.md`.
10. **AI answers can be wrong.** The assistant cites its sources and tells people to check with
    HR. Limits are soft when two requests arrive at the same moment. Keep `AI_PRICE_*_PER_MTOK`
    in line with your provider prices; cost is an estimate.

## Database migration status

| Migration                                         | dev | test |
| ------------------------------------------------- | --- | ---- |
| 20261116000000_platform_foundation                | ✅  | ✅   |
| 20261116000100_organizations_and_audit            | ✅  | ✅   |
| 20261116010000_identity_access_subscriptions      | ✅  | ✅   |
| 20261116020000_user_scope_policies_without_tenant | ✅  | ✅   |
| 20261117000000_organization_structure             | ✅  | ✅   |
| 20261118000000_employee_management                | ✅  | ✅   |
| 20261119000000_time_attendance_leave              | ✅  | ✅   |
| 20261120000000_recruitment_onboarding             | ✅  | ✅   |
| 20261123000000_india_payroll                      | ✅  | ✅   |
| 20261124000000_expenses_travel_assets             | ✅  | ✅   |
| 20261125000000_performance_learning_engagement    | ✅  | ✅   |
| 20261126000000_clients_projects                   | ✅  | ✅   |
| 20261127000000_workflows_documents                | ✅  | ✅   |
| 20261128000000_helpdesk_separation_compliance     | ✅  | ✅   |
| 20261214000000_ai_platform                        | ✅  | ✅   |
| 20261215000000_ai_features                        | ✅  | ✅   |

## Next recommended task

1. Owner reviews Phase 12b:
   - with `AI_PROVIDER=anthropic` (then `ant auth login` or `ANTHROPIC_API_KEY`) and AI turned on
     under **AI settings**, try: _Recruitment → Candidates → Add_ → "Fill from a résumé";
     an application → "Write match notes"; _New job opening_ → "Draft description with AI";
     _My expenses → New claim_ → "Fill from a receipt (AI)" with a receipt photo; _Helpdesk →
     New ticket_ → "Suggest category and priority"; as an agent, "Draft a reply"; a review's
     overall comment → "Check my writing"; _Goals → New goal_ → "Suggest goals"; a closed survey
     → Results → "Find themes";
   - open **Workforce insights** (works with AI off) and "Explain these figures";
   - optionally run `pnpm --filter @hrm/api eval:ai` (real calls, costs tokens).
2. Confirm or override the assumptions above.
3. On approval: commit and push Phase 12b, then start Phase 13.
