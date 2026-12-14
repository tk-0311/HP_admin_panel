# Community Insights — database read contract

Applied and verified **2026-12-13 (America/New_York)** in shared production Supabase project **`apbmaxmpvkaltywewlsh`**, after the user approved the two-function production reader and requested database implementation. [Migration `20261213133353_community_insights_reader`](../../HumorProject_personal/supabase/migrations/20261213133353_community_insights_reader.sql) is **live**; the earlier [proposal link](../database/community-insights.sql) remains a historical pointer.

The authorized change adds only the two Admin-guarded read-only functions and their narrowly scoped execution grants. It creates no tables and changes no existing records, table policies, Auth, Storage, publications or model configuration. No live signed-in report/vote/comment, fixture or AI operation was performed during activation.

## Protected reader

`public.get_admin_community_insights(p_window text default 'all', p_meme_filter text default 'all', p_min_votes integer default 0, p_query text default '', p_limit integer default 25, p_offset integer default 0) → jsonb` delegates through an empty-search-path STABLE invoker wrapper to the matching private STABLE definer function. The implementation requires a nonnull `auth.uid()` and the existing `is_admin()` role guard. Both functions revoke PUBLIC/anonymous/service-role execution and grant authenticated execution only. Existing authenticated private-schema usage is a precondition, not a new schema-wide grant. No existing table permissions or policies change.

Inputs allow `all|7d|30d`, `all|without_votes`, minimum votes `0|5`, a trimmed query up to 200 characters, page limits 1–100 and offsets 0–100,000. Invalid inputs raise `22023`; missing Admin authorization raises `42501`. Search is a literal, case-insensitive substring across published meme ID, caption and public username; `%` and `_` have no wildcard meaning.

The result matches [CommunityInsights](../lib/community-insights.ts), except database meme rows contain `image_path` rather than `image_url`. The Admin server converts this path through its existing published-caption image proxy and omits raw paths. It exposes public usernames, never private profile details, prompts, chain step text, generic run inputs, report data or credentials.

## Measurement semantics

- `generated_at` is one statement timestamp. The time selector means **memes published** within the preceding rolling seven/thirty days; all-time has `window_since: null`. Future-dated posts are excluded. The selector does not claim historical voting activity.
- Votes and comments are the current records attached to that publication cohort, independent of their own timestamps. Votes can be changed/deleted, so this is not an append-only action history.
- A materialized cohort has exactly one row per generation, after separately aggregating votes and comments. Feedback joins cannot multiply one another. Overall approval is `100 × likes / votes`, rounded to one decimal; no votes means `null`. Empty-cohort coverage percentages are also `null`, not measured zeros.
- Totals, feedback/keyword/prompt coverage, people, featured rows, breakdowns and the requested meme page share the same database statement snapshot. None is calculated from a capped recent-vote list or a caller-owned RLS projection.
- The featured three rows and paged memes sort by votes descending, approval descending with null last, publication time descending and ID descending. Meme search/minimum/filter affect the paged collection only, not overview totals or featured comparisons.
- All three humor styles are present even when empty. Topics include inactive and zero-assignment catalog entries. A multi-keyword meme contributes to each relevant topic, so topic totals must not be added as a global total; overall keyword coverage deduplicates generation IDs.
- Voters, commenters and publishing creators are distinct account IDs within the cohort. Participants are their deduplicated union; voter/commenter overlap is explicit. `registered_profiles` is deliberately an all-time account count. None of these is an impression, visitor, retention or active-user measurement.

## Saved prompt attribution

Canonical provenance comes from `prompt_chain_published_media`: saved generation ID, chain ID/name and revision. Generic runs or current chain assignments/names are not used as evidence. The media-link creation timestamp can predate publication, so cohort membership always follows `ai_generations.created_at`.

Purpose comes from immutable source snapshots, joined by **generation ID + chain ID + revision**. Valid source paths are multi-choice `source_concept_publications → source_concept_drafts`, older single-choice `published_generation_id` on a published concept draft **only when no authoritative receipts exist for that job**, and published legacy `source_meme_jobs`. Snapshot kind `article` maps to `news`; `event` maps to `event`. A canonical link with no matching source tuple is `general`.

Credible saved source tuples supplement canonical links when the canonical tuple is absent. Each `(generation, chain, revision, purpose)` is deduplicated before joining feedback. Saved names remain snapshots, with a deterministic name selected for a revision group; blank snapshots display `Unnamed prompt`. Drafts/unpublished options and links to missing/deleted generations do not contribute. A published meme can belong to several chain/purpose groups, so groups may overlap; overall attributed/unattributed coverage counts each generation once. News and Events are purpose labels, not competing rankings.

## Source and verification status

Read-only production metadata inspection confirmed owner-only vote reads, Studio-superadmin-only canonical media-link reads and protected source receipts/drafts. Therefore a normal Admin JWT cannot safely calculate these totals through direct table reads. The installed narrow reader supplies only the required aggregate/published-content projection; it does not relax those existing policies.

The inspection snapshot contained **43 published memes, 18 current votes, three comments, two saved canonical prompt links and one source publication receipt**. These are dated audit observations, not seeded examples or hardcoded UI values. Preflight confirmed that the proposed function names are absent and authenticated private-schema usage already exists.

Offline parsing passed **eight SQL statements and the private PL/pgSQL body**. The exact proposed SELECT was evaluated read-only against existing data without user impersonation or stored fixtures. It returned 14 likes, four dislikes, 77.8% approval, four voters, three commenters, five publishing creators, ten memes with votes, 33 without votes, 17 keyworded memes and two attributed memes. The saved News prompt group correctly used publication revision 2 rather than the chain's current revision 4.

Additional exact-query probes verified without-votes pagination (33 total, 25 returned, continuation available), an empty minimum-five-votes page, an out-of-range page retaining its true total, literal `%`, `_` and quote search, the seven-day publication cohort and an empty cohort with null approval/coverage percentages while retaining all three style rows. These SELECT-only checks validate relational evaluation and output math, not live function grants, signed-in runtime Admin access or browser behavior before the proposal is applied. No test records were created.

Only the approved Community Insights migration was applied. Unrelated pending SQL remains unapplied, and no test votes/comments/publications were created.

## Admin application integration

The prepared application replaces the legacy Signals screen at `/admin/community-insights`, with the existing `/admin#signals` and sign-in destinations resolving to the new route. `GET /api/community-insights` requires the existing Admin JWT and returns uncached, cookie-varying data. It invokes only this protected RPC; it never calculates totals from dashboard pages or directly readable votes. Missing database setup is a persistent HTTP 503/setup state, and access or data errors remain failures rather than empty statistics. Raw image paths are projected through the existing published-caption image helper.

The implemented UI has Overview, Memes, Styles & topics, Prompts and People tabs. It keeps the agreed title, removes the prototype subtitle/feedback banner, and calls the zero-vote filter **Memes without votes**. Search, vote threshold and meme paging affect only the meme collection; publication-window changes affect all measurements. Native detail dialogs link to the existing Comments screen without creating or editing content.

Freshness uses the last successful snapshot, a manual Refresh action, visible-tab polling and refresh on visibility return. Request cancellation/generation guards prevent old responses from replacing a newer selection. Errors persist with Retry; a retained snapshot is labeled as the last successful result. Five votes is a display threshold, not a claim of statistical significance. Topic and prompt breakdown arrays are never silently truncated; the application rejects an oversized/malformed response rather than present partial totals as complete.

## Completed local validation

The integrated Admin suite passed **292 tests**, including API validation, exact-data response parsing, authentication/CSRF regressions, route/login aliases, overview/data rendering, valid tab targets, empty/error/setup states and the reused stale-response/visibility resource tests. The local mocked HTTP integration test was rerun against the completed build after an initial run overlapped build-output regeneration. The required `npm run build -- --webpack` completed successfully, including `/admin/community-insights`; TypeScript also passed. No production report/vote/comment, fixture, AI, Auth or Storage mutation was part of validation.

## Production activation verification

**Migration:** `20261213133353_community_insights_reader`. **Approval scope:** two protected read-only analytics functions in production `apbmaxmpvkaltywewlsh`, following the user's explicit reply to the scoped approval request. The reviewed/applied source SHA-256 was `b698d60c0339704cbbcb5022e884bc3a727dc2cbf5a85638ffb11dbe1108bf2b`; the canonical migration changes only the three provenance header comments.

Read-only catalogs verified both signatures/defaults and JSONB results, STABLE volatility, empty search paths, private-definer/public-invoker placement, and execution ACLs limited to the database owner and authenticated callers. Private-body MD5 is `a04126cf380ff27015b225fabd24da12`; public-wrapper MD5 is `e0b826184774d5a2df5ad480f4176dcf`. Both exactly match the reviewed source. The private body independently checks the signed-in user and existing Admin role. Anonymous, PUBLIC and service-role execution is denied; existing private-schema usage remains unchanged.

An ordinary anonymous Supabase SDK request confirmed the registered REST RPC rejects access with HTTP 401 / PostgreSQL `42501`. This check invoked only the read-only reader. Security-advisor counts are unchanged (13 informational private/no-policy findings, eight legacy anonymous-definer notices, 29 legacy authenticated public-definer notices and one existing password-protection notice). There are no new findings from these invoker-wrapped private readers.

Before/after aggregate counts remained **43 memes, 18 votes and three comments**. Prior exact-query checks and the full server parser confirmed whole-cohort totals, pagination, zero-vote and empty-cohort semantics, literal search, and saved prompt revision attribution against existing records without impersonation. Application code remains the previously tested implementation: **292 Admin tests**, TypeScript and the required production Webpack build passed. The schema-only activation required no new application-code change or additional mutating test.

The database contract is now ready for the implemented Admin page. This database operation does not itself publish a new frontend deployment.
