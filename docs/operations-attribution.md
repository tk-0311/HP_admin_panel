# Historical Operations attribution

Implemented locally on **2026-12-12 (America/New_York)** for Admin's read APIs. Production project **apbmaxmpvkaltywewlsh** was inspected read-only. This feature projects labels from existing metadata; it performs no event UPDATE, schema migration, fixture write or model call. The separately proposed telemetry-v4 migration remains unapplied.

`attributeOperation` preserves saved app/activity values. Missing app attribution can come from a valid saved chain context or an exact known operation/method pair. Conflicting context/operation evidence remains unresolved. Model names, users, timestamps and arbitrary route prefixes are not used to identify an app. The report returns and displays plain app/activity labels. Classification provenance stays internal; API responses omit `derived`, `attribution` and `attributionSummary` metadata.

| Existing evidence | App | Activity |
| --- | --- | --- |
| `caption.generate` + POST | Admin Panel | AI operation |
| `caption.generate` + SERVER_ACTION | Humor Project | AI operation |
| `caption.publish` + POST / SERVER_ACTION | Admin / Personal respectively | Request |
| Known `admin.<resource>.<action>` + matching HTTP method | Admin Panel | Request |
| Known vote/comment/feed/profile server actions; saved-image GET | Humor Project | Request |
| Known Studio UI/catalog operations | Prompt Studio | Request |
| Studio generation/advance and six AI services | Prompt Studio | AI operation |
| `source.draft.poll/run`; image-description poll/run/generate/cache | Admin Panel | Background job |
| `source.ingest` | Admin Panel | Request |
| Source suggestions/generate and draft metadata/choices | Admin Panel | AI operation |
| `source.article.generate` / `source.event.generate` without saved activity | Admin Panel | AI generation, trigger not recorded |

The last two source operations are shared by manual AI actions and background workers. They cannot establish the missing trigger mode, so the feature never guesses that they are background jobs. Unknown operations stay unknown. Existing app/activity fields remain the authoritative values.

Legacy model aggregates combine caption callers and discard app/method, so they show **Combined apps** and AI operation. They are not assigned from model names. Per-request history still receives the specific app inferred from its method/context.

App/activity counts are regrouped from the full route totals only when their sum exactly matches the report's request total. Outcomes, durations, IDs, ordering, pagination and existing totals are unchanged. Percentiles cannot be combined by averaging subgroup percentiles: a reconstructed group receives no invented latency. Real saved group latency is preserved only when that group's recorded counts still match exactly. Overall, route and model latency values remain intact.

Read-only verification on 2026-12-12 grouped the actual telemetry by route, method and context app, then ran the projection locally. All **132** events in that snapshot received both labels: **62 Admin**, **70 Personal**; **105 request**, **16 AI**, **11 job**. These are snapshot counts, not a backfill or a guarantee about future/unsupported operations. The grouped query contained no user IDs, prompts, captions or provider messages. Proof: `/private/tmp/operation-attribution-readonly-verification.json`.

Mock tests cover caller-method distinctions, exact operation allowlists, preserved recorded values, contradictory evidence, shared manual/background routes, legacy model groups, complete count regrouping, percentile limitations, pagination/order and input immutability. The dashboard tests cover plain labels, absence of badges/tooltips, friendly labels and ambiguous hints. No test writes production fixtures or invokes an AI service.

Final local validation: Admin production build and all **262 Admin tests** pass. The local preview was restarted after replacing stale development modules. A subsequent native Chrome observation was unavailable (`cgWindowNotFound`), so this record does not claim final browser observation of the new labels. API/SSR tests and the read-only metadata projection verify the classification.

The user subsequently requested removal of the Derived sign from both display and data. The UI badges/tooltips/explanations and API marker metadata were removed. A read-only audit of production `apbmaxmpvkaltywewlsh` found **zero marker columns**, **zero telemetry contexts with marker metadata**, and **zero Operations reader definitions returning that marker**. It had never been stored in this database, so no database deletion or migration was needed. App/activity classifications and unknown-trigger hints remain available.
