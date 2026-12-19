# Docket

A local-first [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server for tracking job, scholarship and Masters applications. It speaks MCP over stdio, stores everything in a single local SQLite file, and makes no network calls. You (or your MCP client) bring the opportunity details; Docket keeps them organised, computes deadline math, checks eligibility deterministically and logs what changed.

- **8 tools** — `get_profile`, `update_profile`, `add_opportunity`, `next_deadlines`, `missing_documents`, `get_status`, `eligibility_check`, `log_event`
- **Server-side math** — `days_left`, overdue detection, `days_waiting`, `days_left` windows and eligibility verdicts are computed in code from stored dates, never by the model
- **No guessing** — a missing requirement or profile field is `unknown`, never "not required"; ambiguous opportunity names return candidates instead of picking one
- **Provenance kept** — every opportunity stores `source_url` and `fetched_at`; `aggregator` and `unknown` sources are flagged in responses
- **Safe writes** — every write tool supports `dry_run`, returns a short change summary, and updates are atomic

## Requirements

- Node.js **20 or newer** (developed and verified on Node 24.22.1)
- npm (to install dependencies and run scripts). `better-sqlite3` ships prebuilt binaries for common platforms; on other platforms a C/C++ toolchain may be needed to build it.

## Quick start

```bash
npm install
npm run build
npm run seed        # optional: fictional sample data (see "Seed data")
npm test            # 159 tests across 12 files
```

Run the server on stdio:

```bash
npm start           # node dist/index.js
# or, during development:
npm run dev         # tsx src/index.ts
```

`stdout` is reserved for the MCP protocol; the server logs a single ready line to `stderr` only.

### Database location

The database file is `DOCKET_DB_PATH` if set, otherwise `./docket.db` relative to the **server process's working directory**. MCP clients often launch servers from an arbitrary directory, so when you configure a client, pass an **absolute path**:

```json
{
  "mcpServers": {
    "docket": {
      "command": "node",
      "args": ["/absolute/path/to/docket/dist/index.js"],
      "env": {
        "DOCKET_DB_PATH": "/absolute/path/to/docket-data/docket.db"
      }
    }
  }
}
```

The schema is created/migrated automatically on first open (SQLite WAL mode, foreign keys on, `busy_timeout` 5000 ms).

## Tools

| Tool | Access | What it does |
| --- | --- | --- |
| `get_profile` | read | Read the saved profile (GPA, scale, graduation date, work months, English test/score/date). `null` = not recorded. |
| `update_profile` | write | Partially update the profile; `null` clears a field. Validates cross-field rules, auto-clears stale test score/date when the test changes, supports `dry_run`. |
| `add_opportunity` | write | Add a job/scholarship/program with optional requirements, documents and referees; stores provenance, flags aggregator/unknown sources, logs a `created` event, supports `dry_run`. |
| `next_deadlines` | read | Upcoming deadlines from today through today+`days` (default 14) for `saved`/`preparing` opportunities only, soonest first, with computed `days_left`. |
| `missing_documents` | read | Documents not yet `ready` and referees not yet `submitted` for one opportunity, with computed `days_waiting`. |
| `get_status` | read | One opportunity's full state: status, deadline math, documents, referees, last event, last submission, aggregator flag. |
| `eligibility_check` | read | Compare stored requirements with the profile: per-requirement `met`/`not_met`/`unknown` plus an overall verdict (`eligible`/`borderline`/`no`/`unknown`). |
| `log_event` | write | Append an event and apply the matching structured change: a note, status change, document update, referee update or submission. Supports `dry_run`. |

All tools are declared with `destructiveHint: false` and `openWorldHint: false`; read tools also set `readOnlyHint: true` and `idempotentHint: true`.

### Response contract

Every tool returns one text content block containing **compact, single-line JSON** whose first key is a human-readable `summary`:

```json
{"summary":"1 deadline in the next 14 days (2026-12-19 to 2027-01-02): #1 \"Junior Data Analyst\" in 9 days.","today":"2026-12-19","days":14,"until":"2027-01-02","count":1,"deadlines":[...]}
```

Failures use `isError: true` and the same envelope shape:

```json
{"summary":"Invalid input: source_url: source_url must be an http(s) URL","error":{"code":"invalid_input","issues":[{"path":"source_url","message":"source_url must be an http(s) URL"}]}}
```

| Error code | Meaning |
| --- | --- |
| `invalid_input` | Arguments failed schema validation or a domain rule (with `issues` where available). |
| `not_found` | No opportunity matches the given id or title. |
| `ambiguous` | The title reference matches more than one opportunity; `candidates: [{id, title}]` lists up to 8. Pass an id. |
| `unknown_tool` | The requested tool name does not exist (`available` lists the 8 tools). |

Because tool input validation happens in Docket's own tool wrapper (the server uses the SDK's low-level `Server`), schema failures at the protocol boundary come back in this same JSON envelope rather than as an SDK error string.

### Conventions

- **Dates** are `YYYY-MM-DD` calendar dates. "Today" is the UTC calendar date of the server clock. Timestamps are ISO-8601 with an explicit timezone and are normalized to UTC (`...Z`).
- **Opportunity references** (`opportunity` parameter on read/update tools): a numeric id, an exact title (case-insensitive), or a unique case-insensitive substring of a title. A numeric-looking string that does not exist as an id is treated as an id lookup; it is never matched as a title. Ambiguity is always an error, never a guess.
- **Writes** accept `dry_run: true`: the call validates everything and returns the same preview/change description with `dry_run: true` but writes nothing.
- **Missing data is `unknown`.** Omitted/null requirement fields, null profile fields and unparseable English requirements are never treated as "not required" or guessed.

## Tool details

### `get_profile`

No arguments (an empty strict object). Returns `{ profile }` where `profile` has `gpa`, `gpa_scale`, `graduation_date`, `work_experience_months`, `english_test` (`null | none | ielts | toefl`), `english_score`, `english_test_date`. Unknown fields are listed in the summary.

### `update_profile`

Strict partial patch of any of the profile fields above, plus `dry_run` (default `false`). At least one profile field is required.

- Use `null` to clear a field back to unknown.
- Validation applies to the profile **after** the patch: `gpa` cannot exceed `gpa_scale`; `gpa_scale > 0`; `work_experience_months` is a whole number 0–720; `english_score` cannot be set when `english_test` is `none`/`null`, and must be ≤ 9 for IELTS or ≤ 120 for TOEFL; `english_test_date` cannot be set with `none`/`null` and cannot be in the future.
- Changing `english_test` to `none`/`null`, or switching between `ielts` and `toefl`, clears the old `english_score` and `english_test_date` unless replacements are supplied in the same call.
- Returns `{ dry_run, changed: [{field, from, to}], profile }`. A no-op call reports no changes and does not bump `updated_at`.

### `add_opportunity`

Required: `title`, `type` (`job | scholarship | program`), `source_url` (http/https).

Optional: `organization`, `deadline`, `status` (default `saved`), `funding`, `source_kind` (`official | aggregator | unknown`, default `unknown`), `fetched_at` (ISO timestamp, default = now), `min_gpa`, `min_work_experience_months`, `english_requirement`, `notes`, `documents: [{name, status?}]` (status default `needed`), `referees: [{name, status?, asked_at?}]` (status default `not_asked`), `dry_run`.

- Document and referee names must be unique per opportunity (case-insensitive).
- A referee with status `not_asked` cannot have `asked_at`; for other statuses `asked_at` cannot be in the future.
- `flags` contains `aggregator_source` when `source_kind` is `aggregator` and `unknown_source` when it is `unknown`; the summary repeats the warning for aggregators ("verify details on the official page").
- Creates a `created` event. A real call returns `{ dry_run, id, opportunity, documents, referees, flags }`; a dry run omits `id`.

### `next_deadlines`

`days` (whole number 0–3650, default 14; 0 means today only). Includes only opportunities with status `saved` or `preparing`, a non-null deadline, and `today <= deadline <= today + days`. Ordered by deadline, then id. Past deadlines and opportunities without a deadline are excluded. Each item: `{ id, title, organization, type, status, source_kind, deadline, days_left }`. Response also contains `today`, `days`, `until`, `count`.

### `missing_documents`

`opportunity` reference. Returns:

- `documents`: every document whose status is not `ready` (`needed` or `drafting`), as `{name, status}`.
- `referees`: every referee whose status is not `submitted` (`not_asked`, `asked`, `confirmed`), as `{name, status, asked_at, days_waiting}` where `days_waiting` is `daysBetween(asked_at, today)` or `null` when `asked_at` is unknown.
- `counts`: `{ documents_missing, documents_ready, referees_missing, referees_submitted }`.

If nothing is tracked at all, the summary says so instead of implying the application is complete.

### `get_status`

`opportunity` reference. Returns:

- `opportunity`: all stored fields (`id`, `title`, `organization`, `type`, `status`, `deadline`, `funding`, `source_url`, `source_kind`, `aggregator`, `fetched_at`, `min_gpa`, `min_work_experience_months`, `english_requirement`, `notes`) plus `days_left` (negative when the deadline has passed, `null` when no deadline) and `overdue`.
- `overdue` is `true` only when the deadline is in the past **and** status is still `saved` or `preparing`.
- `documents`: `{ ready, total, items: [{name, status}] }`; `referees`: `{ submitted, total, items: [{name, status, asked_at}] }`.
- `last_event`: latest event by insertion order (`{type, note, created_at}`) or `null`. Every new opportunity starts with a `created` event.
- `last_submission`: latest submission (`{cv_version, sop_version, submitted_at}`) or `null`.

### `eligibility_check`

`opportunity` reference. Always returns the three checks in this order — `min_gpa`, `min_work_experience_months`, `english_requirement` — each as `{requirement, required, profile, result, reason}` with `result` in `met | not_met | unknown` and a one-line `reason`. Also returns `overall`, `overall_reason`, and `opportunity: {id, title}`.

**GPA:** `required = min_gpa`; a missing requirement is `unknown`. If the profile has a GPA but no `gpa_scale`, the comparison is `unknown` (the scale is never assumed). `gpa >= min_gpa` is `met` (comparison uses the recorded values; e.g. 8.2 on a 10-point scale is compared numerically as stored).

**Work experience:** `profile.work_experience_months >= min_work_experience_months` is `met`; a missing requirement or profile value is `unknown`.

**English requirement** (conservative parser, no cross-test conversion):

1. Missing requirement → `unknown`.
2. Explicit "no test required" wording (`none`, `n/a`, `not required`, `no English test required`, etc.) → `met`, regardless of profile.
3. No test in profile → `unknown`; profile test is `none` → `not_met`.
4. Requirements mentioning band/section/subscore conditions (e.g. "no band below 6.0", "in each section") → `unknown`, because the profile stores only an overall score.
5. Accepted threshold phrasing: `IELTS 6.5`, `IELTS Academic 6.5`, `IELTS overall band 7.0`, `TOEFL 90`, `TOEFL iBT 100`, `TOEFL internet-based 100`, `Minimum TOEFL score of 90`, and multiple tests separated as alternatives (`IELTS 6.5 or TOEFL 90`, `IELTS: 6.5 / TOEFL: 90`). Plausibility bounds: IELTS > 0 and ≤ 9; TOEFL > 0 and ≤ 120. Conflicting thresholds for the same test make the whole requirement `unknown`.
6. Anything else unparseable → `unknown`.
7. If the parsed tests do not include the profile's test (e.g. profile has TOEFL, requirement says only IELTS) → `unknown`; no conversion table is assumed.
8. Profile test missing a score → `unknown`; otherwise `score >= threshold` is `met`, below is `not_met`. With alternatives, the threshold for the profile's own test is used (e.g. TOEFL 85 against "IELTS 6.5 or TOEFL 90" is `not_met`).

**Overall verdict:**

| Condition | `overall` |
| --- | --- |
| Any check is `not_met` | `no` |
| All three checks are `met` | `eligible` |
| At least one `met`, none `not_met`, at least one `unknown` | `borderline` |
| No check is `met` and none is `not_met` | `unknown` |

### `log_event`

Records an event on an opportunity and applies the matching state change. Strict fields:

- `opportunity` (reference), `type` (`note | status_change | document_update | referee_update | submission`), `dry_run` (default `false`).
- `note`: free text (trimmed, 1–2000 chars). Required for `type: "note"`; optional for the other types, where it is stored as `"<your note> [<automatic change description>]"`.
- Exactly one payload field matching the type may be supplied (an unrelated payload is an `invalid_input` error that names the right `type`):

| `type` | Required/optional payload | Effect |
| --- | --- | --- |
| `note` | `note` required | Appends an event only; no state change, `updated_at` untouched. |
| `status_change` | `status` required | Sets opportunity status (one of the 6 statuses). If unchanged, the event is still logged and `updated_at` is not bumped. |
| `document_update` | `document: {name, status}` | Upserts by name (case-insensitive, keeps stored spelling). New documents are created; unchanged status logs the event only. |
| `referee_update` | `referee: {name, status, asked_at?}` | Upserts by name (case-insensitive). For a new referee or a first move out of `not_asked`, `asked_at` defaults to today. Existing `asked_at` is kept when only the status advances; an explicit `asked_at` (or `null`) is applied as given. `not_asked` requires `asked_at` to be `null` (it is cleared automatically when omitted); `asked_at` cannot be in the future. A referee previously asked without a recorded date keeps it unknown rather than inventing one. |
| `submission` | `submission` optional: `{cv_version?, sop_version?, submitted_at?}` | Inserts a submission row (`submitted_at` defaults to today, cannot be future; versions default to `null`). Moves status `saved`/`preparing` → `submitted`; any other status is left unchanged. Every submission is kept as history; `get_status` shows the latest. |

A real call runs the state change, `updated_at` bump (only when something changed) and event insert in one transaction, and returns `{ dry_run, opportunity: {id, title}, changes, event: {type, note, created_at}, ...payloadFields }`. Event `created_at` is the server clock time. A dry run validates and returns the same preview with `dry_run: true` and writes nothing.

## Data model

SQLite tables (created by migration v1 in `src/db/schema.ts`):

| Table | Columns |
| --- | --- |
| `profile` | single row (`id = 1`): `gpa`, `gpa_scale`, `graduation_date`, `work_experience_months`, `english_test` (`none | ielts | toefl`), `english_score`, `english_test_date`, `updated_at` |
| `opportunities` | `id`, `title`, `organization`, `type` (`job | scholarship | program`), `deadline`, `status` (`saved | preparing | submitted | waiting | rejected | accepted`), `funding`, `source_url`, `source_kind` (`official | aggregator | unknown`), `fetched_at`, `min_gpa`, `min_work_experience_months`, `english_requirement`, `notes`, `created_at`, `updated_at` |
| `documents` | `opportunity_id`, `name`, `status` (`needed | drafting | ready`); unique per opportunity on `name COLLATE NOCASE` |
| `referees` | `opportunity_id`, `name`, `asked_at`, `status` (`not_asked | asked | confirmed | submitted`); unique per opportunity on `name COLLATE NOCASE` |
| `submissions` | `opportunity_id`, `cv_version`, `sop_version`, `submitted_at` |
| `events` | `opportunity_id`, `type`, `note`, `created_at` |

Child rows cascade on opportunity delete. `events.type` accepts `created` (written by `add_opportunity`) plus the five `log_event` types. Enum values are also enforced by `CHECK` constraints.

## Seed data

`npm run seed` (or `npm run seed:reset` / `npm run seed -- --reset`) writes to the configured database (same `DOCKET_DB_PATH` / `./docket.db` resolution as the server). Everything is **fictional**: organizations end in "(fictional)", URLs use reserved `example.com` / `example.net` / `example.edu` domains, and the sample profile is clearly labelled. The script:

- refuses to touch a database that already contains opportunities or any profile field, unless `--reset` is passed (exit code 1 with a message);
- creates 3 opportunities with deadlines **relative to the day it runs**:
  1. **Junior Data Analyst** (job, official source, due today + 9, `preparing`) — eligible against the sample profile; one document (`Cover Letter`) drafting, one referee asked.
  2. **Global Futures Scholarship** (scholarship, `aggregator` source so it is flagged, due today + 21, `saved`) — `borderline` because `min_work_experience_months` is unknown; needs a personal statement and has one referee not asked.
  3. **MSc Applied Data Science** (program, official source, due today − 4, `preparing`) — overdue; `no` because the sample GPA and work months fall below its minimums.
- seeds a fictional sample profile (GPA 3.6/4, 18 months work experience, IELTS 7.0 taken 120 days ago, graduation today + 540) so `eligibility_check` and `get_profile` show meaningful output; replace it with `update_profile`.

## Testing and verification

```bash
npm test            # Vitest: 12 files, 159 tests
npm run typecheck   # tsc --noEmit (src + tests)
npm run build       # tsc -> dist/
```

Test coverage includes, per tool, happy paths, edge cases and validation failures (`tests/*.test.ts`), plus:

- `tests/foundation.test.ts` — date/timestamp parsing, clock context, migrations, constraints.
- `tests/eligibility_parser.test.ts` — the conservative English requirement parser.
- `tests/seed.test.ts` — seed counts, relative deadlines, demo state, overwrite protection and `--reset`.
- `tests/mcp_protocol.test.ts` — real SDK `Client` over an in-memory transport: `tools/list` shape/annotations for all 8 tools, a full tracking flow through real `tools/call` requests (`update_profile` → `add_opportunity` → `next_deadlines` → `missing_documents` → `get_status` → `eligibility_check` → `log_event` dry run + real writes), structured errors, and invalid arguments at the protocol boundary.

### MCP Inspector verification

`@modelcontextprotocol/inspector` is a dev dependency. Interactive web UI (needs a browser; the server command is `node dist/index.js`):

```bash
npm run inspect
```

CLI checks against a seeded temporary database:

```bash
export DOCKET_DB_PATH="$(mktemp -d)/docket.db"
npm run build
npm run seed
npx inspector --cli -e "DOCKET_DB_PATH=$DOCKET_DB_PATH" node dist/index.js --method tools/list
npx inspector --cli -e "DOCKET_DB_PATH=$DOCKET_DB_PATH" node dist/index.js --method tools/call --tool-name eligibility_check --tool-arg opportunity=2
```

(`npm run inspect:cli` runs `tools/list` against `./docket.db` with the default environment.)

Verified on 2026-12-19 with `@modelcontextprotocol/inspector` 2.20.0 against a freshly seeded temp database:

- `tools/list` returned exit code 0 and exactly the 8 tools in order: `get_profile`, `update_profile`, `add_opportunity`, `next_deadlines`, `missing_documents`, `get_status`, `eligibility_check`, `log_event`, with annotations (`readOnlyHint` true only for the five read tools, `destructiveHint`/`openWorldHint` false).
- Every tool was called through Inspector's CLI: `get_profile`; `update_profile` (`dry_run` and real); `add_opportunity` (aggregator flag, and an invalid URL); `next_deadlines` (`days=14` and `days=30`); `missing_documents`; `get_status` (past/overdue program); `eligibility_check` (all three seeded outcomes: `eligible`, `borderline`, `no`); `log_event` (`dry_run`, `referee_update`, real `submission`, and a missing-payload error). Each returned the compact JSON envelope with a one-line `summary`; invalid input returned `isError: true` with `error.code: "invalid_input"`.
- `--strict` schema validation exits 0 with no errors. It prints 7 advisory warnings that nullable fields (`type: ["string", "null"]`) are less portable than `anyOf` for single-type dialect clients; this is legal JSON Schema and does not affect MCP clients.

## Project structure

```
src/
  index.ts              stdio entry point (opens DB, connects transport)
  server.ts             createServer(db, clock?) using the SDK low-level Server
  result.ts             ok/fail envelopes and DocketError
  db/
    connection.ts       openDatabase, defaultDbPath (DOCKET_DB_PATH)
    schema.ts           ordered SQL migrations
    seed.ts             fictional seed script (CLI + seedDatabase)
  domain/
    clock.ts            injectable Clock, ToolContext {now, today}
    dates.ts            strict date/timestamp parsing, addDays, daysBetween
    schemas.ts          shared Zod date/timestamp schemas
    profile.ts          profile row types and helpers
    opportunities.ts    enums, row types, resolveOpportunity, lookups
    eligibility.ts      GPA/work/English checks, conservative parser, overall verdict
  tools/
    define.ts           defineTool wrapper (validation + error envelope)
    index.ts            tool registry
    profile.ts          get_profile, update_profile
    opportunities.ts    add_opportunity
    deadlines.ts        next_deadlines
    documents.ts        missing_documents
    status.ts           get_status
    eligibility.ts      eligibility_check
    events.ts           log_event
tests/                  Vitest suites for every tool + protocol, parser, seed, foundation
```

## Out of scope (v1)

No web UI, chat agent, scraping or fetching of opportunity pages, authentication, cloud sync, or server-side network calls. `add_opportunity` stores structured fields supplied by the caller, including the `source_url` and `fetched_at` the caller provides or the server time when omitted. Tool versioning and data beyond the single local SQLite database are intentionally not included.
