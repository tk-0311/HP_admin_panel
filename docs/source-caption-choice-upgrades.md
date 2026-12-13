# Existing draft caption choices — prepared, unapplied

Prepared **2026-12-12 America/New_York** for shared production Supabase project **`apbmaxmpvkaltywewlsh`**. [Migration `20261213021052_source_caption_choice_upgrades`](../../HumorProject_personal/supabase/migrations/20261213021052_source_caption_choice_upgrades.sql) was created with the installed Supabase CLI's local `migration new` command. **This migration has not been applied.** Its additional schema scope requires explicit approval. This preparation did not connect to a database, generate captions, change existing records or publish memes.

Existing drafts can contain one caption per image because they were generated with an earlier prompt revision. Their original three generation attempts can already be exhausted. The installed three-caption capability governs new generation and does not rewrite those saved drafts. The proposed **Add caption choices** action uses a separate bounded claim to fill each existing image to exactly three choices, preserving every existing caption and stable option index.

The action is explicit. It keeps the ready draft available while AI runs outside the database transaction. An edit, publication, stale source, expired source window, changed image version, expired claim or newer claim prevents an obsolete result from replacing the draft. Failed generation preserves all existing options. The original draft's `attempt_count`, source hash, source snapshot, recommended image and publication fields are never reset or rewritten by this upgrade.

## Database contract

The migration depends on the installed shared draft, multiple-publication and caption-option/metadata migrations. It creates `private.source_caption_choice_upgrades`, with RLS enabled and no policies or direct table grants for `PUBLIC`, `anon`, `authenticated` or `service_role`.

| Column | Type / nullability | Contract |
| --- | --- | --- |
| `draft_id` | `uuid` primary key | References `public.source_concept_drafts(id)` with `ON DELETE CASCADE`; one bounded upgrade state per draft. |
| `status` | nonnull `text` | `processing`, `completed` or `failed`. |
| `attempt_count` | nonnull `integer` | 1–3 separate upgrade claims, including expired or failed claims; unrelated to the original draft generation counter. |
| `token` | nonnull `uuid` | New random claim token for each attempt; retained for idempotent completed delivery. |
| `claimed_by` | nullable `uuid` | References `auth.users(id)` with `ON DELETE SET NULL`; only this authenticated Admin can finish/fail a live claim. |
| `expected_revision` | nonnull `integer` | Positive original draft revision used for compare-and-swap completion. |
| `source_hash` | nonnull `text` | Exact 64-character lowercase hexadecimal source hash captured at claim. |
| `base_options` | nonnull `jsonb` | Original options, array of 1–9 entries, at most 60,000 PostgreSQL stored bytes. |
| `base_chain_snapshot` | nonnull `jsonb` object | Original `chain_id`, `chain_revision`, full `chain_snapshot` and `model`; retained after successful completion for provenance. A retry captures the current ready draft before that attempt. |
| `new_chain_snapshot` | nonnull `jsonb` object | Canonical current saved configuration of the same chain ID at claim. |
| `lease_expires_at` | nullable `timestamptz` | Six-minute lease while processing; null after completion/failure. |
| `completed_revision` | nullable `integer` | Greater than `expected_revision`, present only on success. |
| `error` | nullable `text` | Bounded to 1–700 characters. |
| `last_attempt_at`, `created_at`, `updated_at` | nonnull `timestamptz`, default `now()` | Attempt and state timestamps. |

Checks bind processing to a lease with no completed revision; completed state to a completed revision, no lease and no error; failed state to no lease and no completed revision. Indexes are the primary key and a partial `claimed_by` index for nonnull claimant references. There are no new triggers, sequences, cron jobs, Auth changes, Storage mutations or published-generation/keyword-assignment writes.

Private implementations are Admin-guarded `SECURITY DEFINER` functions with an empty `search_path`. Public wrappers are `SECURITY INVOKER` with an empty `search_path`. Only the guarded public/private RPC pairs receive `authenticated` execution; `PUBLIC`, `anon` and `service_role` execution is revoked. The structural helper `private.source_caption_choices_need_upgrade(jsonb)` receives no client execution grants. The existing `private.source_require_admin()` authorization check is reused.

| Public and private RPC pair | Result | Behavior |
| --- | --- | --- |
| `admin_claim_source_caption_choices(p_job_id uuid, p_expected_revision integer)` | `jsonb` | Locks source, draft and existing upgrade state in order; verifies ready/current/eligible source and current accessible images; requires 1–3 images with at least one group below three captions; claims one of three upgrade attempts. Locks the draft's same canonical chain before reading its current revision. |
| `admin_finish_source_caption_choices(p_job_id uuid, p_token uuid, p_options jsonb, p_model text)` | `uuid` | Verifies claimant, token, unexpired lease and exact unchanged base draft; atomically stores validated choices and effective generation provenance, increments draft revision, then completes the private upgrade. Matching completed delivery returns its draft ID without additional writes. |
| `admin_fail_source_caption_choices(p_job_id uuid, p_token uuid, p_error text)` | `void` | Marks only this caller's matching active processing upgrade failed; preserves the original draft. Foreign, obsolete or expired claims cause no write. |
| `admin_get_source_caption_choice_upgrades(p_job_ids uuid[])` | `jsonb` | Admin-only read for 1–20 distinct nonnull draft IDs; returns availability and bounded attempt state, without tokens, error details, provenance or claimant identities. Unknown IDs are omitted. |

Claim response:

```json
{
  "id": "draft UUID",
  "token": "claim UUID",
  "revision": 6,
  "options": ["existing option objects in saved order"],
  "source_snapshot": {},
  "chain_id": "the existing draft's chain UUID",
  "chain_revision": 3
}
```

The Admin caller must run the same saved chain ID and returned canonical revision. A different global News/Events prompt selection does not silently switch an existing draft's chain. If the canonical chain changes before execution, the normal expected-revision check must reject the run instead of substituting another configuration.

Read response:

```json
{
  "upgrades": [
    {
      "draft_id": "draft UUID",
      "status": null,
      "attempt_count": 0,
      "lease_active": false,
      "can_upgrade": true
    }
  ]
}
```

An absent private state is represented by `status: null` and `attempt_count: 0`. `can_upgrade` additionally requires a ready/current/eligible draft, current accessible images, structurally valid existing options with missing alternatives, fewer than three claims and no active lease. This availability read is advisory; the locked claim is authoritative. The main source-list RPC is unchanged.

## Preserving existing captions and metadata

Completion requires exactly three distinct captions for each existing image, at most nine total. Every final option has exactly these seven keys: `image_id`, `image_path`, `image_updated_at`, `caption`, `reason`, `style`, `keyword_ids`. Each original option remains in its exact original flat index, with unchanged caption text, image ID, path, timestamp and reason. Its AI style and keywords may be refreshed. Only missing alternatives are appended; they use the first saved option's image identity, timestamp and reason for that image. No additional images can enter the draft.

Every caption remains a nonempty single line of at most 280 characters. Existing human captions may be longer than seven words; only appended captions have the seven-word normalized limit. Captions must be globally distinct after NFKC normalization, whitespace collapsing and lowercasing. Every style is `dry`, `wholesome` or `absurd`; zero to four distinct active catalog UUIDs are required per caption. The installed metadata validator checks active catalog membership under the shared catalog advisory transaction lock, acquired before source/draft locks.

Storage objects are locked in UUID order and rechecked for the exact `caption-images` ID, path, timestamp, supported extension, nonarchived/nondeleted state and caller access. Completion preserves the recommended image. It changes only draft `options`, effective `chain_revision`, effective `chain_snapshot`, `model`, `revision` and `updated_at`; the private audit row retains the prior chain/model snapshot and seed options. This describes a derivative generation using the old captions as seeds, rather than claiming that the original captions were first generated with the new configuration.

## Verification and activation

Offline preparation checks passed: the full SQL parses as 20 PostgreSQL statements; all six PL/pgSQL function bodies and the prerequisite `DO` block parse with `pglast`. These checks do not execute DDL, validate live privileges, prove runtime behavior or call a model. No fixture-writing database tests were run.

After explicit approval of this exact migration's scope and target, apply only this named migration. Its last statement before commit activates `caption_choice_upgrades: true` in the existing guarded capability reader, preserving `caption_options_per_image: 3`, `max_images: 3`, `max_options: 9` and `caption_metadata: true`. Applying it does not create upgrade claims or change saved drafts. An Admin must explicitly choose **Add caption choices** to incur AI work and update a selected ready draft.

Before claiming deployment, verify the migration record, table columns/checks/FKs/indexes/RLS, all eight new public/private RPC security modes/search paths/grants, denied helper execution, preserved existing capability ACL and returned flag. Record the date, production target, exact approved scope and read-only verification result in the workspace and all three apps' synchronized `datastructure.md` snapshots. Until those steps are complete, this document describes prepared source only.
