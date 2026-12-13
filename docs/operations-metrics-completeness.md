# Operations metrics completeness

Prepared **2026-12-12 (America/New_York)** for shared production project **`apbmaxmpvkaltywewlsh`**. This is a **proposed, unapplied** database increment. The user requested complete Operations measurements, which authorizes code work but does **not** authorize this production database change. No migration, event insert/backfill/deletion, fixture, Auth change, Storage change or model execution has been performed by this preparation.

Review source: [migration `20261213041246_operations_metrics_completeness`](../../HumorProject_personal/supabase/migrations/20261213041246_operations_metrics_completeness.sql). Apply **only this named migration after explicit project/scope approval**; the pending migration directory also contains unrelated proposals. Existing telemetry RPCs remain unchanged for rolling deployment.

## Why measurements were incomplete

The installed `record_app_telemetry_v3` accepts only 0–120,000 ms durations and restricts failure context to `caption.generate`. Its model/failure aggregates also select only that route. Existing Admin handlers record only selected caption actions, omitting most Admin requests and newer worker flows. Studio's independent operations have no Operations event instrumentation. This change prepares separate app/activity dimensions and wider duration/context support; application instrumentation must also be deployed.

The numbers describe **instrumented authenticated application operations**, not all website traffic, database queries, provider calls, billable tokens, or infrastructure utilization. A single user action can make several real app/service requests. Each recorded boundary has its own route/app/activity; do not add its rows together and call that a provider-call or unique user-action count. Cached work is not a provider call. No usage-token or cost estimate is added by this schema.

HTTP status and business outcome remain independent. An operation returning HTTP 200 can have `success=false`. Dashboard error rate uses business outcomes; the HTTP breakdown uses the actual recorded transport status.

## Proposed table contract

`public.app_telemetry_events` retains its existing identity, columns, indexes, RLS, table-level DML denials and relationships. It gains:

| Column | Type/default | Meaning/check |
| --- | --- | --- |
| `surface` | nullable `text`, no default | `admin_panel`, `humor_project`, `prompt_studio`; null means historical/unrecorded app. |
| `activity` | nullable `text`, no default | `request`, `job`, `ai`; null means historical/unrecorded activity. |
| `measurement_version` | nonnull `smallint`, default `1` | `1` or `2`; the new writer explicitly inserts `2`. Older writers retain `1`. |

The named `duration_ms` check changes from `0..120000` to `0..3600000`. Old writers keep their original 120-second validation. Old clipped durations cannot be reconstructed. The dashboard flags version-1 events exactly at 120,000 ms as **potentially clipped**, without claiming that every such request exceeded the old cap. The nullable dimensions prevent invented historical app/job attribution. There are no new indexes, foreign keys, roles or schema-usage grants.

## New writer

```sql
public.record_app_telemetry_v4(
  p_route text, p_method text, p_success boolean,
  p_duration_ms integer, p_http_status integer,
  p_error_category text default null,
  p_provider_status integer default null,
  p_model text default null,
  p_chain_context jsonb default null,
  p_surface text default null,
  p_activity text default null
) returns void
```

The two trailing arguments default to null for a unique callable signature but **must be supplied with valid nonnull values**. Other field bounds remain the installed contract: route 1–100 characters; supported methods `GET/POST/PUT/PATCH/DELETE/SERVER_ACTION`; HTTP/provider statuses 100–599; category at most 80 characters; model at most 100 characters. Timing is 0–3,600,000 ms.

The public function is a `SECURITY INVOKER` wrapper over a same-signature private `SECURITY DEFINER` implementation with an empty search path. The implementation requires a current `auth.uid()`. Admin-surface events require `is_admin()`, except an already allowlisted `private.source_ingestors` account may record exactly `source.ingest` with activity `request`. This narrow exception does not change the ingestion allowlist, its roles or business-data access. Other surfaces remain authenticated diagnostic reporting, not a proof of trusted provider billing.

Failure context remains a JSON object of at most 2,000 bytes with only `surface`, `phase`, `stepId`, `stepIndex`, `stepCount`, `stepPosition`, `stepTitle`, `stepDurationMs`, `provider`, `includeImage`. It is accepted only for failed operations. `surface` must equal the event surface. Existing phase/provider enums, UUID/boolean checks and 1–80-character titles remain. Optional step indices/count/position allow 1–20; an index requires count/title and cannot exceed count. Step duration allows 0–3,600,000 ms. Arbitrary context fields, prompt/output text, error messages and user/credential payloads are rejected. Unlike v3, context may accompany any instrumented operation route and the Studio surface.

The writer retains the existing probabilistic 30-day retention cleanup. Migration application itself does not run that cleanup or add synthetic events. Application fallback to v3 should be marked as legacy coverage, respect its original bounds and context restrictions, and inspect returned RPC errors without delaying product behavior indefinitely.

## New read APIs

Both public readers are invoker wrappers over private guarded definers, with empty search paths and a current `auth.uid()` plus `is_admin()` check.

`get_admin_operations_metrics_v2(p_window_hours integer default 24)` accepts only nonnull `24` or `168`. Its old response fields remain compatible:

- `windowHours`, `since`, plus new `measuredAt`.
- `totals`: requests, successes, failures, outcome error rate, p50/p95/p99. Empty-window counts are zero and latency values are **null**, not measured zero.
- `routes`: route/method/surface/activity groups with requests, successes, failures, error rate and p50/p95/p99.
- `generations`: model/surface/activity/route groups selected where model is recorded, activity is `ai`, or the controlled operation route is `caption.generate`, `source.generate`, `source.article.generate`, `source.event.generate`, `image.description.generate`, `source.suggestions`, `source.draft.metadata`, or `source.draft.choices`. The route predicate keeps pre-provider failures visible when no model/context has yet been recorded. Idle polls (`source.draft.poll`, `image.description.poll`) and cached description work (`image.description.cached`) do not match that predicate. These are **AI operation** groups, not provider-call counts. All old per-model metric fields remain.
- `chainFailures`: all failed AI operations or recorded chain contexts, with route/surface/model/provider status. Group keys omit changing step duration/step ID while preserving link index/title/phase.
- `errors`: outcome failure category/provider-status counts.
- `httpStatuses`: exact `{httpStatus: number|null, requests, successes, failures}` groups.
- `surfaces`: `{surface, requests, successes, failures, p50_ms, p95_ms, p99_ms}`; null is historical/unrecorded.
- `activities`: `{activity, requests, successes, failures, p95_ms}`; null is historical/unrecorded.
- `coverage`: reader `measurementVersion:2`, window-local first/last event timestamps, `legacyEvents`, `legacyDurationSamples`, `unknownSurfaceEvents`, `unknownActivityEvents`.

`get_admin_operations_request_page_v2` retains the exact eight parameters, defaults, validation, filters and pagination bounds of the existing reader. Each request gains `surface`, `activity`, `measurementVersion`; existing `chainContext` and HTTP/outcome data remain. Filters apply before total/pagination. Sorting remains stable by time then identity, with null HTTP statuses last in either direction. No client-submitted SQL or dynamic identifiers are used.

All six new function signatures revoke execution from `PUBLIC`, `anon` and `service_role` and grant execution only to `authenticated`. Private schema usage is unchanged. No public table reads, new direct table access or broader profile/source access is granted. Existing RPC ACLs are deliberately untouched.

## Verification and rollout

Offline PostgreSQL parsing passes for all 23 migration statements and all three PL/pgSQL bodies. [SELECT-only synthetic verification](../database/tests/operations-metrics-completeness-readonly.sql) contains 25 checks over copied aggregate/page SELECTs and in-memory VALUES rows: 24-hour/7-day/empty windows, actual slow timing, HTTP-200 business failure, all AI/app/activity groups, legacy limitations, request filters and stable pagination. It writes no fixture and does not invoke a writer RPC. On 2026-12-12, all 25 checks passed in a read-only SELECT against the target database, using in-memory synthetic rows without fixtures or writer RPCs. This verifies the copied query semantics, not installation of the new functions. Parsing and synthetic reads do not verify the unapplied live RLS, permissions, runtime writer execution or provider behavior. See the [Admin](operations-coverage.md), [Personal](../../HumorProject_personal/docs/operations-coverage.md) and [Studio](../../prompt_chain/docs/operations-coverage.md) coverage inventories.

After explicit approval, apply only the named migration, verify columns/checks/function bodies/search paths/grants read-only, run the synthetic SELECT checks, then deploy the app instrumentation/readers. Verify existing account behavior without creating agent-driven test records unless that write scope is separately approved. Update the workspace and all three app data references only after authorized deployment, keeping the marked verified shared snapshot identical. Before application, leave that snapshot unchanged and label this proposal unapplied.

Application verification before production approval: all **249 Admin**, **134 Personal** and **198 Studio** tests pass (581 total), and all three production builds pass. Personal used `next build --webpack` because this environment denied Turbopack CSS-worker port creation, including a retried build; Admin and Studio used their normal build scripts. These tests use mocked services and create no live fixture/model request. The new database functions are still unapplied.
