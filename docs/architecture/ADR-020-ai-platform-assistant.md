# ADR-020: AI platform and HR assistant (Phase 12a)

- Status: Accepted (2026-12-14, Phase 12a). The assumptions below await owner confirmation.
- Builds on:
  - ADR-006: AI provider abstraction and the guardrails Phase 12 must meet.
  - ADR-018: company document library.
  - ADR-019: helpdesk knowledge base.
- Owner decisions (2026-12-14):
  1. Claude **and** OpenAI-compatible providers behind one interface, chosen in configuration.
  2. Embeddings come from a configurable OpenAI-compatible endpoint.
  3. Phase 12 is split:
     - **12a:** AI foundation, HR assistant and policy Q&A.
     - **12b:** recruitment AI, document intelligence/OCR, workforce insights, automation.

## Context

The master instructions (§5.23) ask for:

- assistants and policy Q&A, built on a provider abstraction;
- prompt versioning, embeddings, pgvector and RAG;
- tenant- and permission-aware retrieval;
- token and cost tracking, rate limits and AI audit logs;
- PII filtering and prompt-injection protection;
- human approval for sensitive actions.

ADR-006 already provides the `AiProvider` interface, the `OpenAiCompatibleProvider` (plain `fetch`,
Zod-validated) and the pgvector helpers. This ADR adds the rest of the platform and the first
feature built on it.

## Decision

### Providers (`modules/ai`)

- **Chat provider (`AI_PROVIDER`):** `disabled` (the default), `anthropic` or `openai-compatible`.
  Domain code sees only `AiProvider`, and only the adapter files import a vendor SDK.
- **`AnthropicProvider`** uses the official `@anthropic-ai/sdk` (1.14.0, pinned).
  - Default model: `claude-opus-5-5`. Effort is set explicitly (`AI_EFFORT`, default `medium`).
  - Adaptive thinking is always on (this model rejects any other setting).
  - Requests are streamed and collected with `finalMessage()`, so long answers never hit HTTP
    timeouts.
  - Prompt caching: one top-level `cache_control`.
  - **Refusals:** `stop_reason: "refusal"` is handled before reading content. Server-side
    `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) is on unless
    `AI_ANTHROPIC_FALLBACKS=false`.
  - **Preserved thinking:** each assistant turn's native content blocks, thinking included, are
    stored and replayed **verbatim**. Each conversation's system prompt and tool set are frozen when
    it is created. The history is therefore append-only, and
    `thinking.block_binding.prefix_mismatch_behavior = "drop_block"` (beta
    `thinking-binding-controls-2026-08-01`) only degrades a turn if that ever fails; it never errors.
  - **Credentials:** `AI_API_KEY`. When it is empty, the SDK's own chain applies:
    `ANTHROPIC_API_KEY` or an `ant auth login` profile.
- **`OpenAiCompatibleProvider`** gains tool calling: `tools`, `tool_calls` and `tool` messages.
- **Agent loop.** Both adapters implement `runTurn()`:
  - The adapter runs the tool loop, at most **6 tool rounds**.
  - The **assistant service** executes each tool call through a callback: permission check, input
    validation, the same service method the UI calls, and an audit row.
  - The loop lives in the API, not in a hosted agent service. The tools are in-process service
    calls that must run under the caller's tenant transaction and permissions, and the same loop
    must work with any OpenAI-compatible provider.
- **Embeddings (`AI_EMBEDDING_PROVIDER`):** `disabled` or `openai-compatible`, with
  `AI_EMBEDDING_BASE_URL` / `AI_EMBEDDING_API_KEY` (defaulting to `AI_BASE_URL` / `AI_API_KEY`) and
  `AI_EMBEDDING_MODEL` / `AI_EMBEDDING_DIMENSIONS`. Anthropic has no embeddings API.
- **Prices are configuration, not code.** Per million tokens:
  - `AI_PRICE_INPUT_PER_MTOK`, `AI_PRICE_OUTPUT_PER_MTOK`, `AI_PRICE_CACHE_WRITE_PER_MTOK`,
    `AI_PRICE_CACHE_READ_PER_MTOK`, `AI_PRICE_EMBEDDING_PER_MTOK`;
  - `AI_PRICE_CURRENCY` (default `USD`).
  - Cost is computed with Decimal. It is `null` when no price is configured, and the cache prices
    fall back to the input price.

### Organization opt-in and limits (`ai_settings`)

- **AI is off for every organization until an administrator turns it on**
  (`ai.settings.manage`): turning it on sends tenant content to the configured provider.
- **Limits:**
  - messages per user per day (default 50);
  - an optional monthly token limit for the organization.
  - Both are checked before every turn, in their own transaction, so a rejected call is kept on
    record (outcome `LIMITED`) even though the request fails. Limits are soft under concurrency:
    two requests sent at the same moment can both pass the check.
- **PII redaction** is on by default (it can be turned off per organization).

### Knowledge index and retrieval (RAG)

- **Sources:**
  - published library documents (PDF text, extracted with `unpdf` 2.2.2, pinned; scanned PDFs
    without a text layer are reported as having no text, and OCR is Phase 12b);
  - published knowledge-base articles.
- **`knowledge_sources`** records each source's fingerprint (library version or article
  `updated_at`), its status and chunk count. **`knowledge_chunks`** stores:
  - about 1,200-character chunks with a 200-character overlap, split on paragraph boundaries;
  - an English full-text GIN expression index on the content;
  - an optional `vector` embedding with its model name.
- **Indexing:**
  - a BullMQ sweep every 10 minutes, for organizations with AI enabled only;
  - a "Re-index now" action;
  - changed sources are rebuilt, and removed or archived ones are deleted from the index;
  - a run and the sweep can overlap: each source is rewritten under a transaction-level advisory
    lock, so passages are replaced, never duplicated.
- **Retrieval is hybrid:**
  - full-text ranking (the question's words OR-combined with `to_tsquery('english', …)`, so a
    partial match still ranks), plus cosine similarity when
    embeddings are configured and the chunk's model matches;
  - the two lists are merged with reciprocal rank fusion, keeping the top 6 chunks.
- **Permission-aware retrieval.** The candidate set is limited, before any ranking, to:
  - library documents that `LibraryService.list()` returns for the caller (audience rules,
    published only);
  - published articles.
  - Nothing else can reach a prompt.

### HR assistant (`modules/assistant`)

- **Conversations:**
  - The caller owns their conversations; nobody else can read them, administrators included.
  - At most 40 messages per conversation; after that, start a new one.
  - The system prompt (`assistant.v1`) and tool set are frozen when the conversation is created.
  - Today's date is prefixed to each user message, so the system prompt never changes.
- **Tools:**
  - Read-only in 12a. Each tool declares its permission, which is checked **again at call time**.
    Each calls the same service method as the UI, as the caller, so RLS and the service's own
    scope rules apply.
  - The tools:
    - search company knowledge;
    - my profile;
    - my leave balances;
    - my leave requests;
    - my attendance today;
    - my pending approvals;
    - my team (direct reports);
    - my helpdesk tickets.
- **Answers:**
  - Plain text, shown as text (never rendered as HTML or Markdown links/images).
  - Citations carry only the knowledge sources actually retrieved in that turn; any other id is
    dropped.
- **No actions in 12a.** The assistant cannot apply for leave, approve or change anything; it
  links to the screen instead. Drafted actions with human confirmation come with automation in
  12b. AI is never the decision-maker for hiring, firing, promotion, compensation or discipline.

### Guardrails

| Risk                    | Control                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data leaving the tenant | Organization opt-in; tenant-filtered retrieval; tools run as the caller                                                                                                                                                                                                                                                            |
| PII in prompts          | `redactPii()` (business-rules) masks before any provider call: Aadhaar-like 12-digit groups, PAN, IFSC, card numbers (Luhn), e-mail addresses, phone numbers and long account-like numbers. It covers user text, tool output and retrieved text. The user still sees their own original message.                                   |
| Prompt injection        | Retrieved and tool content is wrapped as `<untrusted_data>` with tag-breaking text neutralised; the system prompt says it is data, not instructions. The impact is bounded: tools are read-only and scoped to the caller, and there are no outbound tools (no web, e-mail or links rendered), so there is no exfiltration channel. |
| Cost / abuse            | Per-user daily messages, organization monthly tokens and the global request throttler                                                                                                                                                                                                                                              |
| Audit                   | `ai_usage` (tokens, cost, model, prompt version, latency, outcome) and `ai_tool_calls` (tool, redacted input, outcome) are append-only. Settings changes and re-indexing go to the audit log.                                                                                                                                      |
| Hallucinated sources    | Citations are validated against the retrieved set; the prompt asks the model to say when the company documents do not cover a question                                                                                                                                                                                             |

### Permissions (new)

| Permission           | Who (system roles)                                 |
| -------------------- | -------------------------------------------------- |
| `ai.assistant.use`   | owner, admin, hr_admin, finance, manager, employee |
| `ai.settings.manage` | owner, admin                                       |
| `ai.usage.read`      | owner, admin, finance                              |

## Assumptions (to confirm with the owner)

1. AI stays off per organization until an administrator enables it.
2. The assistant is read-only in 12a.
3. Conversations are private to their owner, administrators included. Usage rows (tokens, cost)
   are visible to `ai.usage.read`, but never the content.
4. Indexing uses English full-text search; other languages work through embeddings only.
5. Messages per user per day default to 50. There is no monthly token limit unless one is set.
6. The evaluation suite that gates prompt and model changes comes with 12b. 12a ships the
   versioned prompt and deterministic guardrail tests.
7. Answers are returned whole, not streamed token by token; streaming to the browser comes later.

## Consequences

- No AI output is ever simulated. With `AI_PROVIDER=disabled`, or AI off for the organization, the
  UI says so and nothing is called.
- Tests stub only the provider's network boundary: an in-process OpenAI-compatible HTTP server for
  integration tests, and an injected `fetch` for the Anthropic SDK in unit tests.
