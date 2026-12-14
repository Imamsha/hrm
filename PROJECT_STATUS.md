# Project status

_Last updated: 2026-12-14_

## Current phase

**Phase 12a — AI foundation, HR assistant and policy Q&A: implemented and verified locally,
awaiting owner approval (not committed).** Design: [ADR-020](docs/architecture/ADR-020-ai-platform-assistant.md).

- Phases 01–11b: approved and pushed (Phase 11b + demo seed = `b764230`); CI not checked from
  this machine (no `gh` CLI).
- Phase 12 was split at owner request: **12a** (this) and **12b** (recruitment AI, document
  intelligence/OCR, workforce insights, automation).

**Next phase (after approval):** Phase 12b.

## Phase 12a verification (2026-12-14)

| Check                                                     | Result                                                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run typecheck lint test build` (11 packages)  | ✅ 37/37 tasks (`--force --concurrency=2`)                                                                                                |
| `pnpm format:check`                                       | ✅ clean                                                                                                                                  |
| Unit/component tests                                      | ✅ API 96 · shared-types 3 · validation 97 · api-client 12 · design-tokens 38 · business-rules 128 · ui-web 12 · web 79 · mobile 8 (jest) |
| Integration tests (real Postgres/Redis/S3/Mailpit)        | ✅ 162 passed (149 earlier + 13 Phase 12a, AI provider = in-process OpenAI-compatible stub)                                               |
| Migrations                                                | ✅ 15 applied to dev and test; drift check reports no difference                                                                          |
| Playwright E2E (production build + separate API on :3101) | ✅ 17 passed, 15 skipped by design. New: with no provider configured, the assistant and AI settings explain why, and the usage page opens |
| Real AI provider                                          | ⏳ not called from this machine (no key); the Anthropic integration is covered by unit tests against the SDK's HTTP stream                |
| GitHub Actions                                            | ⏳ runs when Phase 12a is pushed                                                                                                          |

## Phase 12a delivered

- **Providers (chosen by the deployment):**
  - `AI_PROVIDER=anthropic`: Claude through the official SDK (`@anthropic-ai/sdk` 1.14.0,
    pinned), model `claude-opus-5-5` by default, with prompt caching and automatic fallback when
    a request is declined.
  - `AI_PROVIDER=openai-compatible`: any compatible server.
  - `disabled` (default).
  - Embeddings come from an optional OpenAI-compatible endpoint; keyword search works without it.
- **AI settings** (owner, admin): AI is off until an organization turns it on. Settings:
  messages per person per day, tokens per month, and masking of personal data before it is sent
  (on by default). A knowledge index view with "Re-index now".
- **HR assistant** (every role):
  - answers questions about company policy from published company documents (PDFs with a text
    layer) and help articles, citing them as [S1] with links;
  - searches only the documents that person may read;
  - looks up the person's own profile, leave balances and requests, today's attendance, pending
    approvals, team and helpdesk tickets. It is read-only and uses the same permissions as the
    screens.
- **Safety:**
  - every tool result is treated as untrusted data;
  - personal data is masked;
  - conversations are visible to their author only;
  - every tool call is logged;
  - messages, usage and tool calls cannot be edited.
- **Usage & cost** (owner, admin, finance): calls, tokens and estimated cost by feature, person
  and day, with limited, refused and failed counts. Prices are configuration
  (`AI_PRICE_*_PER_MTOK`); nothing is hard-coded.

## Assumptions (recorded in ADR-020; the owner may override)

1. AI is off for every organization until an administrator turns it on.
2. The assistant is read-only. It never changes data or makes employment decisions.
3. Personal data is masked before any provider call unless an organization turns masking off.
4. Conversations are private to their author: administrators see usage, not content.
5. 50 messages per person per day by default; no monthly token limit unless one is set.
6. Answers arrive whole (no word-by-word streaming) in 12a.
7. Only PDFs with a text layer and help articles are indexed; scanned PDFs need OCR (12b).

## Issues found and fixed during Phase 12a

1. **Rejected calls were not kept on record:** the limit check wrote its `LIMITED` usage row
   inside the transaction it then aborted. It now runs in its own transaction (found by the
   integration test).
2. **Tool inputs could break the audit write:** masking the serialised input could turn a long
   number into a bare `[NUMBER]`, which is invalid JSON. Masking now works value by value.
3. **Overlapping index runs** (a settings change and the sweep) could duplicate passages. Each
   source is now rewritten under an advisory lock (tested with two concurrent runs).
4. The provider transcript was first stored as `jsonb`, which reorders keys and would have broken
   the verbatim replay Claude requires. It is stored as `TEXT`.
5. Citations gained the marker (`ref`) so the UI can match "[S2]" in an answer to its source, and
   the grouped form "[S1, S2]" is recognised.
6. **A date-dependent Phase 11a test** (`workflows.int.test.ts`) requested leave about three
   weeks ahead; from mid-December that lands in a leave year not yet accrued, so it failed today.
   It now uses the next Monday and credits the balance if that is in the next year.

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

## Next recommended task

1. Owner reviews Phase 12a:
   - set `AI_PROVIDER=anthropic` in `.env`, then run `ant auth login` (or set
     `ANTHROPIC_API_KEY`), and restart `pnpm dev`;
   - as owner, open **AI settings** and turn AI on; publish a policy PDF under **Company
     documents** or an article in **Knowledge base**, then press "Re-index now";
   - ask the **HR assistant** a policy question and a personal one ("How much casual leave do I
     have?"); sign in as an employee from the demo data and compare;
   - check **AI usage**. Set `AI_PRICE_*_PER_MTOK` to your provider's current prices to see
     cost.
2. Confirm or override the assumptions above.
3. On approval: commit and push Phase 12a, then start Phase 12b.
