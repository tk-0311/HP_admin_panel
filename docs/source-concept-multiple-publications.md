# Multiple caption choices from one source draft

Applied and verified **2026-12-12 (America/New_York)** in production Supabase project **`apbmaxmpvkaltywewlsh`**. [Migration `20261213015814_source_concept_multiple_publications`](../../HumorProject_personal/supabase/migrations/20261213015814_source_concept_multiple_publications.sql) is **applied and verified**. It is part of the separately reviewed [caption-options extension](source-concept-caption-options.md). Preparing or applying this setup does not run AI, classify existing drafts, create posts or backfill data.

An Admin can check one to nine saved image/caption choices and publish the complete selection once. A draft may contain up to three captions for each of up to three images. Each selected caption becomes a separate meme with its image. Unselected captions remain unpublished, and completing publication closes the source draft. Publication is atomic: all selected memes and their eligible keyword assignments are saved together, or none are saved.

## Saved style and keywords

The new caller uses `admin_publish_source_concept_choices_auto(p_job_id uuid,p_expected_revision integer,p_choice_indices integer[]) → uuid[]`. It supplies saved indices only. Every selected caption must already have its own AI-classified `style` (`dry`, `wholesome` or `absurd`) and `keyword_ids` (zero to four distinct active catalog UUIDs). Styles may differ within the same image or batch. There is no caller-selected fallback style; an unclassified caption must be classified before publication.

The publisher rechecks the shared active keyword catalog under the same `meme-keywords:catalog` advisory lock used by the existing Admin keyword catalog/assignment functions. It validates every selected caption's metadata, current source content hash/eligibility, expected draft revision and saved image ID/path/full update timestamp/access before creating any post. A deleted or deactivated keyword requires refreshed classification; empty keyword arrays are valid and never force an unrelated topic.

Newly inserted generations receive corresponding `public.meme_keyword_assignments` rows with `source = 'ai'` inside the publication transaction. A new non-client source-specific creation helper mirrors the existing canonical validation, owner/fingerprint locks, content-key deduplication and draft cleanup, and returns an explicit `created` flag from its own `INSERT RETURNING`. Only `created = true` permits AI tag insertion. Existing legacy Admin writers do not all acquire canonical locks, so an earlier existence check or transaction-ID inference is insufficient. Canonical deduplicated generations, publication retries and existing Admin tag corrections retain all assignments unchanged, including an intentionally empty assignment set. This extension uses the already installed keyword tables and does not depend on the separate, unapplied general-purpose automatic-keyword migration.

## Receipt table and compatibility

The migration adds one private RLS-protected table, `private.source_concept_publications`:

| Column | Contract |
| --- | --- |
| `draft_id` | Required FK to `public.source_concept_drafts`, `ON DELETE CASCADE`. |
| `choice_index` | Required integer 0–8; `(draft_id,choice_index)` is the primary key. |
| `generation_id` | Nullable FK to `public.ai_generations`, `ON DELETE SET NULL`; deletion never recreates a post. |
| `published_style` | Required saved per-caption `dry`, `wholesome` or `absurd`. |
| `published_by` | Nullable audit FK to `auth.users`, `ON DELETE SET NULL`. |
| `created_at` | Required `timestamptz`, defaults to `now()`. |

The primary key indexes draft lookups; two additional indexes cover generation and publisher FKs. RLS is enabled with no direct `PUBLIC`, anonymous, authenticated or service-role table access. No table policies or direct client grants are added. The source draft's singular selection/publication/style fields retain the first selected option for compatibility; the receipt table records every choice's actual style.

No old row is backfilled. Existing published single-choice drafts remain readable and retryable through virtual receipts derived from their original singular fields. The existing single-choice private implementation delegates to the legacy batch API during the first migration. The capability migration, applied last, replaces that batch implementation with delegation to the automatic publisher. After activation, even older clients cannot override stored per-caption styles or bypass keyword persistence by supplying a style argument. Old published matching selections still return their original recorded IDs/styles.

In this first migration there are nine affected functions: three guarded public-invoker/private-definer RPC pairs (automatic publishing, legacy batch publishing and receipt reads), the replaced private single-choice wrapper, one non-client metadata validator, and the non-client source-specific creation helper. All have empty search paths. New RPCs are executable only by `authenticated` and retain the existing Admin guard. `PUBLIC`, anonymous and service-role execution is revoked; both internal helpers additionally deny authenticated execution. The creation helper derives its owner from the guarded caller; it accepts no caller-supplied owner UUID.

## Selection and retry contract

Indices must be 1–9 distinct non-null existing saved indices in a one-dimensional array with a lower bound of one. Values range from 0 to 8. The publisher canonicalizes them into ascending order; returned generation UUIDs follow that order. It records Studio chain-media provenance for each result using the draft's original generation snapshot.

A matching retry uses the exact normalized index set and returns its recorded generation IDs without new posts or keyword writes. A different set raises `40001`. Receipt styles are authoritative; callers do not supply a style to the automatic API. A deleted recorded generation raises `P0002` and is never silently recreated. Before capability activation only, the legacy four-argument batch API retains its original single-style compatibility behavior.

`admin_get_source_concept_publications(p_job_ids uuid[]) → {publications:[{draft_id,choice_index,generation_id,published_style}]}` accepts 0–20 distinct non-null draft UUIDs and returns at most 180 receipts in draft/option order. It unions old virtual single-choice receipts without a backfill. Deleted generations remain JSON null. It exposes no claimant token, source text, caption, prompt or audit user ID.

## Transaction and lock behavior

The automatic publisher takes the shared keyword catalog lock first, then the existing `caption-publish-owner` advisory lock. Its canonical fingerprints use each selected caption's stored style and the owner; all selected fingerprint locks are acquired in a consistent lock-key order before source/job rows.

Canonical cleanup can retire older caption drafts whose triggers lock linked sources. The batch therefore reserves its target source and the caller's existing source-linked canonical-draft sources in source UUID order, followed by those canonical draft rows. Reservations use `NOWAIT`, preventing a batch from waiting on another source after locking its own job. Known generation rows are locked with `FOR SHARE NOWAIT` before the job lock to prevent legacy writers changing a deduplicated image/caption/style before receipt commit and to avoid generation-deletion/FK-update inversions. If the creation helper discovers a result inserted by a racing legacy writer, its lookup also takes a nonwaiting share lock before using that result. The observed draft revision/status is rechecked after locking.

Selected image objects are locked in UUID order before the first publisher call. Posts, AI keyword assignments for genuinely new generations, provenance links, receipts and final draft state share one transaction. Lock contention or a detected deadlock becomes retryable `40001` and rolls the complete transaction back. The existing broad canonical publisher and other legacy creators remain unchanged; only the new source-specific helper supplies the exact insertion result required for AI tag preservation.

## Verification and activation

Read-only production inspection confirmed the exact keyword catalog advisory-lock key, assignment columns and `source` constraint, and canonical owner/fingerprint deduplication behavior. This does not verify the proposed functions live. Independent review and offline parsing passed for both prepared files: 20 + 17 SQL statements, 9 + 10 function definitions, 5 + 5 PL/pgSQL bodies and the dependency DO block. These checks do not prove live RLS, contention, rollback or provider output. No fixture-writing test, SQL write, classification, AI call or publication was performed during preparation.

After explicit target/scope approval and compatible app deployment, activate **this migration → save and verify the four compatible News/Events prompt-text updates → caption-options/capability migration last**. Verify each installed schema/configuration change read-only and update all three app data contracts plus the workspace index. Existing drafts remain intact until a separate explicit classification or generation action.


### Live activation verification — 2026-12-12

The user explicitly authorized enabling the prepared automatic style/keyword feature in production project `apbmaxmpvkaltywewlsh`. Only `20261213015814_source_concept_multiple_publications` and `20261213015819_source_concept_caption_options` were applied. Read-only catalogs verified all 18 unique scoped function definitions/security/search paths/grants, the private receipt table (six columns/six constraints/three indexes/RLS/no direct client grants), and the three widened draft checks. The final capability is active, and the signed-in Admin page displayed enabled caption classification with the setup warning gone. Existing assignments were unchanged, there were zero publication receipts, and the 33 ready/six failed drafts remained present. No source import, AI classification/generation, backfill, Auth/Storage mutation or publication was performed during activation. Security WARN counts were unchanged; one expected informational RLS-without-policy finding was added for the protected private receipt table. Live provider output and publication concurrency remain distinct from setup/read verification.
