# Meme and comment reporting — database contract

Applied and verified **2026-12-13 (America/New_York)** in the shared **production** Supabase project **`apbmaxmpvkaltywewlsh`**, after the user explicitly approved implementing the prepared reporting/review database setup. [Migration `20261213092349_content_reporting_and_admin_review`](../../HumorProject_personal/supabase/migrations/20261213092349_content_reporting_and_admin_review.sql) is **live**. The earlier [proposal link](../../HumorProject_personal/supabase/proposals/content_reporting_and_admin_review.sql) is retained as a historical pointer.

Approval covered the two private reporting/review tables, ten guarded functions, supporting indexes and scoped grants/RLS. No existing report, review, fixture, content, Auth or Storage data was created or changed. Existing content visibility, publication, deletion, policies and roles remain unchanged; the only addition on an existing content table is its `caption_comments` read-order index.

Pre-apply read-only inspection confirmed no conflicting reporting object/function/index names and existing authenticated private-schema usage. The current content contracts are `public.ai_generations`, `public.caption_comments`, public profile usernames, and `public.is_admin()` checking `profiles.role = 'admin'`.

## User and Admin behavior

Personal exposes **Report meme** and **Report comment** to signed-in users. A report contains a reason and optional details. Submission only succeeds after the protected RPC confirms its receipt. Reasons are `spam`, `harassment`, `hate`, `sexual_content`, `violence`, `misinformation`, and `other`; trimmed details are limited to 1,000 characters. Neither the reporter ID nor evidence text comes from a browser-supplied identity/snapshot.

Admin has **Content → Comments** and **Content → Reports**. Comments has exactly **Needs review** and **All comments** filters. A comment needs review **only when it has an open user report**. Never-reported comments remain available under All comments and show no review button, report counts or review history. Reported comments have one clickable **Needs review** or **Reviewed** button that opens their details. Generation-specific filtering uses the same reader and review operation. The compact table shows ID, Comment, Meme ID, Author, Date and Review; long comments are truncated and full text/time belongs in detail.

Review means that an Admin checked the content. It does not remove, hide, approve publication of, or edit a meme/comment. Reviewing a comment resolves every currently open report for that comment. Reviewing a report resolves all currently open reports for the same target and, for a still-existing comment, records its comment review. All affected receipts have the same reviewer, time and note. The UI should make this target-wide behavior clear.

The report reader includes the submitted content snapshot and `target_available`, so reports remain reviewable if the source content has since been deleted through another existing workflow. A missing target must not be treated as a newly missing report.

## Private tables

Both new tables have RLS enabled, no client-facing policies, and **no direct table privileges** for PUBLIC, anonymous, authenticated or service-role clients. Access occurs only through the guarded functions below. Existing authenticated `USAGE` on the private schema is a deployment precondition, not a new schema-wide grant.

### `private.content_reports`

| Columns | Contract |
| --- | --- |
| `id uuid` | Primary key; `gen_random_uuid()` default. |
| `reporter_id uuid` | Derived from `auth.uid()` on submission. Auth FK with `ON DELETE SET NULL` preserves evidence when an account is removed. |
| `target_type text`, `target_id uuid`, `generation_id uuid` | Type is `meme` or `comment`; all IDs nonnull. A meme's target ID must equal its generation ID. Target/generation IDs deliberately have **no content FK**, preserving report evidence after content deletion. |
| `reason text`, `details text` | Allowlisted reason; nonnull details default `''`, maximum 1,000 characters. |
| `target_content text`, `meme_caption text`, `image_path text` | Captured from actual content, not caller-supplied. Caption/comment evidence uses `btrim`, matching existing content length checks and preserving all non-padding content. Stored content is 1–1,000 characters; meme caption 1–280; optional image path at most 200. Stores a path, never a signed URL. |
| `status text`, `created_at timestamptz` | Nonnull status `needs_review` or `reviewed`; default `needs_review`. Nonnull creation timestamp. |
| `reviewed_at timestamptz`, `reviewed_by uuid`, `review_note text` | Reviewer FK with `ON DELETE SET NULL`; nonnull note default `''`, maximum 1,000 characters. Open rows have no reviewer/time/note; reviewed rows require a review timestamp. A deleted reviewer may leave the identity null. |

Unique `(reporter_id, target_type, target_id)` allows one report per person and target, including after review. The primary-key/unique indexes plus indexes for open target, status queue, global creation order, reporter/hour limit, generation lookup and nonnull reviewer references support these operations. Deleting an account clears its reporter/reviewer references; it does not delete report evidence.

### `private.caption_comment_reviews`

`comment_id uuid` is the primary key and references `caption_comments(id) ON DELETE CASCADE`. `reviewed_at timestamptz` is nonnull. Nullable `reviewed_by uuid` references Auth with `ON DELETE SET NULL`, with an index on nonnull reviewers. Deleting a comment removes its current review marker; report evidence remains separately retained.

## RPCs and JSON

Every public function is an empty-search-path **SECURITY INVOKER** wrapper. Its private implementation is empty-search-path **SECURITY DEFINER** and checks `auth.uid()`; Admin implementations also call the existing `public.is_admin()`. All ten functions revoke execution from PUBLIC, anonymous, authenticated and service-role callers, then grant only authenticated execution. Authorization is enforced inside the implementation even when called directly through the private-schema function grant. No service-role key or user-supplied role is used.

| Public function | Result |
| --- | --- |
| `submit_content_report(p_target_type text, p_target_id uuid, p_reason text, p_details text default '')` | `{id, status: 'needs_review' \| 'reviewed', already_reported: boolean}`; only a receipt for the calling person's target. |
| `admin_list_caption_comments(p_filter text default 'needs_review', p_query text default '', p_limit integer default 25, p_offset integer default 0, p_generation_id uuid default null)` | `{items, total, limit, offset, has_more}`. Items: `{id, generation_id, content, created_at, author_id, author_name, meme_caption, image_path, needs_review, report_count, open_report_count, reviewed_at, reviewed_by}`. |
| `admin_review_caption_comment(p_comment_id uuid)` | `{id, reviewed_at, reviewed_by, resolved_reports}`. |
| `admin_list_content_reports(p_filter text default 'needs_review', p_target_type text default 'all', p_query text default '', p_limit integer default 25, p_offset integer default 0, p_generation_id uuid default null)` | `{items, total, limit, offset, has_more}`. Items: `{id, target_type, target_id, generation_id, reason, details, status, created_at, reporter_id, reporter_name, target_content, meme_caption, image_path, target_available, reviewed_at, reviewed_by, reviewer_name, review_note}`. |
| `admin_review_content_report(p_report_id uuid, p_review_note text default '')` | `{id, status: 'reviewed', reviewed_at, reviewed_by, resolved_reports}`. |

Both list filters accept only `needs_review` or `all`; report target filtering accepts `all`, `meme` or `comment`. Limits are 1–100, offsets 0–100,000, and trimmed query length is at most 200 characters. Search is case-insensitive **literal substring** matching, including IDs; `%` and `_` have no wildcard meaning. Rows sort by `(created_at DESC, id DESC)`. An out-of-range page returns an empty item list with the correct filtered total. Names use only the public `username` field, never private names, email, address or other profile details.

Reporter identity and report details are Admin-only. Personal receives no report list, reporter identity, review note or other people's receipt. Nullable historical reviewer IDs are valid after account deletion. Reports with deleted identities use a corresponding safe display name.

## Duplicate, rate and concurrency rules

- One report per caller/type/target is immutable. Duplicate retries return the existing ID/status and do not create or reopen a report. This remains true after a target is deleted.
- Each person may create at most **10 new reports in a rolling hour**. Existing receipts are checked before the rate limit. A transaction-scoped per-person advisory lock serializes the count and insertion.
- Submissions then take a transaction-scoped per-target advisory lock. Review operations use the same target lock, so a report inserted after a review remains open and reopens the comment queue. No review acquires the per-person submission lock.
- Evidence capture checks the actual target. A comment's parent generation is locked before the child for consistency with cascade deletion order. Key-share locks prevent target deletion during capture.
- An already reviewed report returns its saved review receipt without rewriting the actor, timestamp or note, and without resolving newer reports that happen to target the same content. A comment with no new open reports likewise preserves its existing review receipt.
- Review notes are trimmed and limited to 1,000 characters. A target-wide review updates only currently open reports; previous review receipts remain unchanged.

Error codes: `42501` authentication/Admin denial; `22023` invalid inputs; `P0002` missing target/report; `54000` new-report hourly limit. A missing RPC/schema must yield a setup-unavailable state, not a successful report/review message.

## Applied migration and verification

The production migration record is **`20261213092349_content_reporting_and_admin_review`**. The exact approved query had SHA-256 `7562d61bb3e32a884d236a95eecf882918a7815abf6037748192da68051f6317`; the canonical migration file changes only its two provenance header comments. At initial setup, all **ten function-body MD5 hashes** matched the reviewed source. The comment reader was subsequently replaced by the applied reported-only queue correction below.

Read-only post-apply inspection verified:

- Both private RLS-enabled tables, **18 columns**, **17 constraints** and **11 total indexes** (three PK/unique plus eight explicit indexes, including the existing comments-table read-order index). Column defaults/nullability, bounded-text/status/reason checks and declared FK delete actions match this contract.
- No table policies or direct anonymous/authenticated/service-role table access; ACLs belong only to the database owner. This deliberately denies direct access outside the guarded functions.
- All ten function signatures, argument names/defaults, JSONB results, STABLE list readers/VOLATILE mutations, empty search paths, private-definer/public-invoker placement and exact owner/authenticated execution ACLs. Anonymous, PUBLIC and service-role execution is denied. Existing authenticated private-schema usage is unchanged.
- Existing `ai_generations` and `caption_comments` policies remain unchanged. Initial setup contained **zero reports and zero comment review markers**.
- Ordinary anonymous Supabase SDK requests to both read-only Admin list RPCs reached the registered REST functions and were denied with HTTP 401 / PostgreSQL `42501`. No mutating RPC was called during this check.
- Security-advisor warning counts are unchanged: eight legacy anonymous definer-function notices, 29 legacy authenticated public-definer notices and one existing password-protection notice. The only change is two expected informational [RLS enabled without policy](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy) notices for the new private deny-all tables (11 → 13). No new warning-level finding was introduced.

Before application, offline parsing passed **46 SQL statements and five PL/pgSQL bodies**, all **141 Personal tests** and **270 Admin tests** passed, and both production Webpack builds passed. Those checks and catalog verification do not claim a live signed-in submission/review or real concurrent-request test. No mutating report/review call, test fixture, seed, backfill, content change or Auth/Storage mutation was performed during setup.

Personal and Admin application integration is implemented locally and now has the required live database contract. Remote frontend deployment is separate from this database operation.

## Reported comments only — applied correction, 2026-12-13

Within the existing approved production reporting/review scope, the user refined the behavior to one review button and stated that comments only need review when reported. [Migration `20261213094125_reported_comment_review_queue`](../../HumorProject_personal/supabase/migrations/20261213094125_reported_comment_review_queue.sql) is **applied and verified read-only** in `apbmaxmpvkaltywewlsh`. It replaces only `private.admin_list_caption_comments`; no table, index, grant, policy, role, content, report, marker, Auth or Storage data was changed. The original setup migration remains the historical initial contract.

The reader computes `report_count` across all historical reports and `open_report_count` across pending reports in one grouped aggregation. `needs_review` and the Needs review filter now require `open_report_count > 0`. A missing review marker no longer queues a comment. Existing markers supply review metadata only; no marker backfill or cleanup was performed.

The Admin list/detail UI suppresses review/report controls and history when a comment has never been reported (`report_count = 0`). Reported comments and report rows use one clickable status button, replacing the separate badge and Review action. Personal's report controls remain available so a person can make a first report.

The SQL transaction guarded the expected original body hash `c2a88fd8bea4efcd1dcb8a11bfc43910` before replacing the reader. The installed new body hash is **`b3b24d2f329808a61ca56c5c17041ab4`** and matches the reviewed correction. Read-only verification confirmed the same signature/defaults, JSONB return, STABLE volatility, guarded private definer, empty search path and owner/authenticated execution ACLs; anonymous and service-role execution remain denied. Security-advisor counts are unchanged.

The exact reader SELECT was evaluated read-only with default filter parameters, without impersonating a user or creating fixtures: All comments returned the two existing never-reported comments with `report_count = 0` and `needs_review = false`; Needs review returned zero. Reports and review-marker tables remained empty. These results verify the actual query but do not claim a signed-in Admin browser interaction or a positive live report/review test. The correction parsed offline (four SQL statements, including both DO/function PL/pgSQL blocks), **19 focused mocked tests** passed and the Admin production Webpack build passed.

## Keep or delete reported content and record the decision — local app update and unapplied SQL

The shared Reports and Comments detail dialog, including meme-filtered views, offers **Keep content** and **Delete content** for available content with open reports. Deletion asks for confirmation. Under **All reports**, completed decisions show **Kept**, **Deleted**, or **Already unavailable**. The detail retains the reported text, reason, reviewer, review time and optional note. Old reviews with no recorded decision remain readable as **Reviewed**, without inferring the decision from present-day content availability.

`POST /api/reports/:id/review` and `POST /api/comments/:id/review` accept `action: 'keep' | 'delete'`. An omitted action defaults to keep and uses the existing review RPC signature. The [proposed migration](../database/delete-reported-content.sql) is **unapplied** in production project `apbmaxmpvkaltywewlsh`. It adds a nullable `private.content_reports.review_action` constrained to `kept`, `deleted`, or `unavailable` on reviewed rows. The existing guarded reads and review functions keep their signatures and include the recorded outcome. The new delete RPC verifies a report ID or comment ID from the route. Comment deletion checks the precise last-reviewed timestamp to detect a stale decision. Both API actions require CSRF and a signed-in Admin.

`admin_delete_reported_content(p_report_id uuid, p_comment_id uuid, p_expected_reviewed_at timestamptz, p_review_note text)` acquires the existing target lock, verifies an open report, and deletes the exact target and records `deleted` on its open reports in one transaction. It preserves stored report evidence and previous review receipts. Meme deletion uses the existing Admin delete function and cascade actions for associated comments and votes. Reports about those comments remain available for review. Keeping a present target records `kept`; resolving a report for an already missing target records `unavailable`. These values are recorded when the decision is made and later content changes do not rewrite them. The migration performs no backfill or content deletion on application. Production application and live deletion tests require separate authorization.
