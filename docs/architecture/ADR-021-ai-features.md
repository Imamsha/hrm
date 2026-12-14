# ADR-021: AI features in the modules (Phase 12b)

- Status: Proposed (2026-12-14), Phase 12b. Builds on [ADR-006](ADR-006-ai-platform.md) and
  [ADR-020](ADR-020-ai-platform-assistant.md).
- Owner decisions (2026-12-14):
  - everything in one phase (12b);
  - receipts and scanned documents are read by the AI vision model;
  - workforce insights are aggregate-only, with no per-employee predictions.

## Context

Earlier phases deferred AI help to "Phase 12":

- **Recruitment:** résumé parsing, skill extraction, candidate summaries, job-description help
  (ADR-013: AI never decides).
- **Expenses:** receipt OCR (ADR-015).
- **Helpdesk:** ticket classification and suggested replies (ADR-019).
- **Performance and engagement:** review writing help, goal suggestions, survey comment themes
  (ADR-016).
- **Attendance and workforce:** analytics beyond the day summary (ADR-012).

Phase 12a delivered the guardrails these need:

- a provider abstraction, and organization opt-in;
- limits, metering and cost;
- PII masking and untrusted-data wrapping;
- permission-aware retrieval.

## Decision

### One pattern: a structured AI task that suggests, and a person who decides

Every 12b feature is an **AI task**: one provider call that returns JSON in a fixed shape. The
result is a **suggestion** shown in the UI. The person edits it and saves it through the module's
normal endpoint and validation. No AI task writes business data, changes a status, or ranks
people.

- **Task registry** (`modules/ai-tasks`): each task declares:
  - an id and a prompt version;
  - the system prompt;
  - an effort level and an output-token cap;
  - the full Zod output schema.
- **Model-facing schema.** It is derived from the Zod schema and simplified to what structured
  outputs accept: no length or number bounds, `additionalProperties: false`, every property
  required, and nullable values as `anyOf [T, null]`.
- **Validation.** The answer is always re-validated with the full Zod schema. If it does not
  pass, or the model declined or ran out of tokens, the request fails with 503 ("The AI
  suggestion could not be used…"), and the call is metered as `ERROR` or `REFUSED`.
- **Provider support.** `AiProvider.extract()` is added:
  - Anthropic: `output_config.format` (json_schema); images as base64 `image` blocks and PDFs as
    base64 `document` blocks; adaptive thinking at the task's effort; refusal fallbacks.
  - OpenAI-compatible: `response_format: {type: "json_schema", strict: true}`, images as
    `image_url` data URLs.
  - PDFs with a text layer are sent as text (extracted locally with `unpdf`, so cheaper and
    provider-neutral). Scanned PDFs need Claude; on other providers the user is asked to upload
    a photo or image instead.
- **Access.** Every task call needs:
  - the module permission of the screen it helps;
  - access to the record, checked by the module's own service (for example, only agents of a
    confidential category can get a suggested reply);
  - AI turned on for the organization, within its limits.
- **Limits.** The daily per-person limit now counts every request a person makes (assistant
  messages and AI tasks); indexing does not count. The monthly token limit counts everything.
- **Metering.** One `ai_usage` row per call (feature = task id, with the prompt version), with
  no content. No new tables: suggestions are not stored.

### Tasks

| Task                        | Who                                                                                  | Input sent to the provider                                                                                                                                                                      | Output                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `recruitment.resume-parse`  | `recruitment.candidate.manage`                                                       | Résumé text (PDF text layer; scanned PDFs or images through vision), **with e-mail addresses and phone numbers masked**                                                                         | Name, current company and title, experience in months, location, skills, short summary. E-mail and phone are found locally. |
| `recruitment.match`         | `recruitment.candidate.read` + access to the application                             | Opening (title, description, requirements, experience range); candidate profile and résumé text, masked                                                                                         | Summary, matched skills, missing skills, strengths, open questions for the interview. **No score and no recommendation.**   |
| `recruitment.job-draft`     | `recruitment.opening.manage`                                                         | Title, department, employment type, experience range, the user's notes                                                                                                                          | Description and requirements, written without gendered or age-coded language                                                |
| `expenses.receipt-read`     | anyone who files claims (`employees.self.access`)                                    | The receipt image or PDF, and the organization's active expense category codes and names                                                                                                        | Merchant, date, currency, amount (decimal string), short description, suggested category code, confidence notes             |
| `helpdesk.triage`           | anyone raising a ticket                                                              | Subject and description (masked), and the active **non-confidential** categories                                                                                                                | Suggested category and priority, with a one-line reason. Confidential categories are never suggested.                       |
| `helpdesk.reply-draft`      | an agent who can see the ticket                                                      | Ticket subject, description and public comments (masked); the top passages from published help articles and company documents the agent may read                                                | A reply draft, and the article references it used. Internal notes are not sent.                                             |
| `performance.writing-check` | anyone writing a review comment (`employees.self.access`)                            | The user's draft text (masked)                                                                                                                                                                  | A clearer rewrite, and flags for vague, personality-based or potentially biased wording (with the reason)                   |
| `performance.goal-ideas`    | anyone creating goals (`employees.self.access`)                                      | The user's job title and department, and their notes                                                                                                                                            | Three to five goal ideas (title, description, measure and unit where it makes sense)                                        |
| `engagement.survey-themes`  | `engagement.survey.manage`, after close, when responses ≥ the survey's minimum group | Free-text answers only, masked, without respondent, department or time, shuffled; each answer capped at 2,000 characters                                                                        | Themes with sentiment and an approximate count, each with a **paraphrased** example (never a verbatim quote)                |
| `insights.narrative`        | `ai.insights.read` (new: owner, admin, HR admin)                                     | **Aggregates only**, computed in code: headcount, joiners, leavers, attrition, leave days per person, hiring funnel, helpdesk volumes and median resolution time. Small departments: see below. | A short narrative: highlights, possible drivers phrased as questions, suggested follow-ups                                  |

### Workforce insights

- `GET /ai/insights?from&to` computes the aggregates in code, works without any AI provider, and
  is the attendance and workforce analytics carried from Phase 05.
- The narrative is an optional AI task over those numbers.
- Departments smaller than 5 people are merged into "Other"; if "Other" is still smaller than 5,
  its figures are hidden. Hidden groups are never shown or sent to the provider.
- **No per-employee prediction or scoring exists anywhere (owner decision).**

### Evaluation suite

- `apps/api/evals/<task>.jsonl` holds golden cases per task: input, expected fields, and phrases
  that must or must not appear. The content is fictional.
- `pnpm --filter @hrm/api eval:ai [task-id…]` runs the cases against the configured provider and
  prints each case's result per task and prompt version, with token totals; it exits non-zero
  when a case fails. It calls the real provider and costs money, so it is run by hand before a
  prompt version changes. It never runs in CI.
- In CI, contract tests check that each task's model-facing schema is accepted by the rules
  above, that every task has at least three well-formed cases, and that every expectation names
  a field the task really returns.

## Guardrails added

| Risk                         | Control                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI deciding about people     | Suggestions only; no scores, rankings or recommendations for candidates or employees; per-employee prediction excluded by owner decision                |
| Bias in hiring and reviews   | Prompts exclude protected characteristics; job drafts avoid coded language; the writing check flags personality-based and biased wording                |
| Survey anonymity             | Themes only after close and above the minimum group size; no metadata sent; paraphrased examples only                                                   |
| Personal data                | Masking as in 12a; résumé contact details found locally and masked before sending; receipts and scanned documents are the one unmasked input (an image) |
| Malformed or injected output | Structured output plus full Zod re-validation; documents and free text wrapped as untrusted data; nothing is executed or saved without a person         |
| Cost                         | Per-task effort and output caps; text layer preferred over vision; per-person daily and organization monthly limits                                     |

## Assumptions (the owner may override)

1. Suggestions are not stored. Only metering is kept, so nothing new needs retention rules.
2. Receipt images are sent unmasked (masking an image is not possible). The owner accepted
   sending receipts to the provider by choosing vision OCR.
3. Survey themes need the survey to be closed and at least its minimum group size of responses.
4. The insights page shows one date range at a time, by department only; filters by company,
   location or grade come with Phase 13 analytics.
5. Effort is `low` for extraction tasks and `medium` for writing and narrative tasks.

## Consequences

- New permission `ai.insights.read`; no new tables.
- New AI calls appear in AI usage by feature.
- The evaluation suite must be updated, and run by hand, whenever a prompt version changes.
