# News & Events queue workflow

Applied and verified read-only on **2026-12-12 (America/New_York)** in production Supabase project **`apbmaxmpvkaltywewlsh`** after the user explicitly approved **enabling both updates**. [Migration `20261213032244_source_queue_workflow_and_recoverable_deletion`](../../HumorProject_personal/supabase/migrations/20261213032244_source_queue_workflow_and_recoverable_deletion.sql) is **applied**, prepared originally as `20261213030405`. Only this workflow and the separately approved event-footer reader were applied. Setup deleted/restored no source and invoked no generation, publication or backfill action. The caption-choice upgrade remains unapplied.

The user confirmed that existing published articles without drafts should join the automatic queue, and that an Admin may manually generate a draft for any future confirmed event even before its automatic window. The two-minute application pause between automatic generations remains unchanged.

## Eligibility and automatic selection

`private.source_is_eligible(public.source_items)` is now the general source-availability predicate used by existing manual claim, save and publication guards. It requires `status = 'available'` and `deleted_at IS NULL`, plus:

- **News:** its publication timestamp is at or before the current instant, or its date-only publication date is at or before the current New York date. Articles no longer expire merely because their publication is more than seven days old.
- **Events:** its start is at or after the current instant and its status is `CONFIRMED`. Manual generation therefore permits an event more than 14 days away. Past, tentative and cancelled events remain unavailable for generation.

The new internal `private.source_is_auto_eligible(public.source_items)` requires general eligibility and, for events, a start before the same New York wall time **14 calendar days** after the current instant. The event interval is half-open: a start exactly at the current instant qualifies, while a start exactly at the 14-day horizon is deferred. Calendar arithmetic happens in `America/New_York` before conversion back to `timestamptz`, so daylight-saving transitions preserve the intended local time. News has no additional age limit.

Only the automatic branch of `private.admin_claim_source_concept_draft(uuid,integer,boolean)` switches to this automatic predicate. Existing first-seen ordering, stable source/hash identity, legacy-draft/publication exclusion, selected kind-specific canonical chain, source revision checks, six-minute leases, claim tokens, final source/image checks and failed-attempt retry schedule remain. Already ready/published/skipped drafts are not regenerated automatically. Deleted sources cannot be claimed, finalized or published through the existing availability checks.

The existing `source_concept_drafts_attempt_count_check` is widened from `1..3` to positive integers. The counter remains monotonic and is never reset. **Automatic generation retains the three-claim threshold.** Only an explicit Admin request for an eligible source without a usable saved draft may retry beyond three: failed, stale, expired-processing, or ready-with-stale-image jobs. Valid ready drafts and skipped jobs retain their original three-attempt protection. The extra allowance does not activate the separate proposed caption-choice upgrade, and is not a background retry bypass. Integer overflow is rejected before an increment.

## Server-backed views

The existing public/private `admin_list_source_concept_drafts(p_view text,p_kind text,p_offset integer,p_source_id uuid)` signature remains. The reader filters the complete record set **before** its 20-row pagination and total calculation.

| View | Records |
| --- | --- |
| `queue` | Available, undeleted, manually eligible sources without a current usable concept draft or publication. Includes current processing/failed/stale jobs and future confirmed events beyond the automatic window. Sources blocked by a current legacy ready/published/active job are excluded. |
| `drafts` | Existing current ready-draft behavior, excluding deleted sources. |
| `history` | Existing generation/publication/skip history behavior, excluding deleted sources. |
| `sources` | All undeleted gathered sources, including past/cancelled events that an Admin may want to delete. Retained for compatibility and the All sources surface. |
| `deleted` | Deleted sources once each, newest deletion first, with at most the latest concept job for context and a restore action. |

Each source item additionally returns `auto_eligible:boolean`, `deleted_at:string|null`, `can_delete:boolean` and `can_restore:boolean`. The existing `eligible` remains general/manual availability. An undrafted event eligible only for manual generation has `status:"manual_ready"`; a deleted source has `status:"deleted"`. `latest_job.manual_retryable` is true for an eligible failed/stale/expired-processing concept job, independent of its automatic attempt budget. Existing `latest_job.retryable` retains the automatic threshold. Tokens and deletion actor IDs are not exposed by the reader.

The legacy private `admin_list_source_memes` keeps its original views and JSON contract but hides deleted sources. This avoids old callers showing a deleted source in their active/history lists. Existing guarded wrappers and ACLs are retained through `CREATE OR REPLACE`.

## Recoverable deletion and restore

`public.source_items` gains:

| Object | Contract |
| --- | --- |
| `deleted_at` | Nullable `timestamptz`, no default. A tombstone, not a physical row deletion. |
| `deleted_by` | Nullable `uuid` FK to `auth.users(id)` with `ON DELETE SET NULL`. |
| `source_items_deleted_actor_check` | A nondeleted source cannot retain a deletion actor; a deleted source may retain a null actor after account deletion. |
| `source_items_deleted_page_idx` | `(deleted_at DESC,id DESC)` where deleted, for the recovery view. |
| `source_items_deleted_by_idx` | Partial nonnull actor index, supporting the FK delete action. |

Existing source RLS and direct client privileges remain unchanged; authenticated clients still have no direct source DML. No new table, RLS policy, trigger, sequence, scheduler or service-role credential is introduced.

New public/private RPC pairs:

| RPC | Result and behavior |
| --- | --- |
| `admin_delete_source_item(p_source_id uuid,p_expected_revision integer)` | Returns the source UUID. Verifies Admin/current source revision, locks the source and its jobs in deterministic order, rejects any active generation for any source hash, then sets the tombstone/actor and increments source revision. |
| `admin_restore_source_item(p_source_id uuid,p_expected_revision integer)` | Returns the source UUID. Verifies Admin/current deleted source revision and no active generation, clears the tombstone/actor and increments revision. Retains the original `available`/`skipped` source state. |
| `admin_get_source_queue_capabilities()` | Returns `{"version":2,"event_window_days":14,"article_expiry_days":null,"manual_future_events":true,"source_deletion":true}` after the entire workflow is installed. |

Deletion retains source identity, job rows, caption options, leases that have already expired, publication receipts, published memes, votes, keywords, image references and chain history. Restore can recover a retained ready draft if its source/image versions still match; otherwise the ordinary current-source rules require a new draft. Restore does not automatically unskip an intentionally skipped source.

The existing text-only concept and legacy draft editors, and both skip implementations, additionally reject a deleted source before changing its contents. Their prior nondeleted-source behavior and ACLs remain intact; both editors already acquire the source before their job/draft rows.

The original ingestion function explicitly names updated columns and never clears either new tombstone column. Its existing stable `source_key` uniqueness therefore prevents later scrapes from reviving a deleted identity, even when the article/event text changes. The source can receive newer gathered facts while remaining deleted. The migration leaves ingestion code unchanged and includes a guarded hash check against the inspected live definition.

The internal `private.source_has_active_generation(uuid)` checks active legacy/concept leases. If the independently proposed `private.source_caption_choice_upgrades` table later exists, it also checks its active leases using fixed SQL with a bound UUID; this migration does not depend on or activate that proposal.

## Security, verification and activation

All affected functions have an empty `search_path`. The three new public wrappers are `SECURITY INVOKER`; their three private implementations are Admin-guarded `SECURITY DEFINER`. Only the guarded pairs receive authenticated execution; `PUBLIC`, anonymous and service-role execution is revoked. The two new internal helpers are invokers with client execution denied. Existing helper/claim/reader permissions remain unchanged.

The migration contains optimistic hashes for nine inspected live definitions (eligibility, claim, concept reader, legacy reader, both text editors, both skip implementations and unchanged ingestion), and checks the old attempt constraint before changing it. A concurrent database edit causes the transaction to abort for reconciliation. The capability pair is installed last in the same transaction, independently of caption-generation capability flags.

Offline preparation verified **32 PostgreSQL statements** and all **12 PL/pgSQL function/preflight bodies** with `pglast`. This is syntax/static verification, not live DDL/runtime proof. No fixture-writing database tests were performed. The approved post-apply read-only eligibility check constructed synthetic composite values without inserting rows; all 13 cases passed.


### Deployment record — applied 2026-12-12

The user explicitly approved both named updates for production `apbmaxmpvkaltywewlsh`. Read-only migration history confirms `20261213032244`; both new columns are nullable with no defaults, the Auth FK uses SET NULL, the actor check and two partial indexes match, and the attempt counter remains positive. Source RLS stays enabled; authenticated source INSERT/UPDATE/DELETE stays denied. All 16 scoped body hashes, security modes, volatility, empty search paths and ACLs matched preparation. New internal helpers deny client execution; scoped guarded RPCs permit authenticated callers only. Existing public legacy wrappers were not replaced, and their previous service-role EXECUTE grants remain unchanged behind their existing Admin guard. Anonymous private-schema USAGE remains absent.

All 13 post-apply synthetic eligibility cases passed without stored fixtures, including old/future news, exact/lower/upper event boundaries, manual-only later events and unavailable source states. The post-apply tombstone count was zero. Both Personal/Admin builds and all 124 Personal tests pass; the prior full Admin suite passed 226 tests. The workspace and all three app data contracts contain the same verified increment. Native signed-in Admin refresh verified the 14-day rules, Deleted sources tab and Delete source control with the prior setup notice gone. No source action was clicked. A Needs a draft accessibility read timed out, so complete visual coverage of every view is not claimed; no live delete/restore or model/provider test was performed.

The approval enables the existing app runner to process newly eligible sources during normal authorized activity. The agent did not click source deletion/restoration, generation or publication, and did not create backfill fixtures. This workflow does not activate the independent caption-choice upgrade.

Post-deployment checks completed: the only added public-definer findings belong to the separately approved public event reader (anonymous 7 → 8, authenticated 28 → 29). Its deliberate three-field public projection is documented in the event-reader contract; private-schema access remains absent for anonymous callers. Existing leaked-password and multiple-policy findings were unchanged. No unrelated setting or grant was modified.
