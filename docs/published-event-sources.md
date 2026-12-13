# Published event sources

Applied and verified read-only on **2026-12-12 (America/New_York)** in production Supabase project **`apbmaxmpvkaltywewlsh`** after the user explicitly approved **enabling both updates**, including this public event-title/link scope. [Migration `20261213032247_published_event_sources`](../../HumorProject_personal/supabase/migrations/20261213032247_published_event_sources.sql) is **applied**, prepared earlier as `20261213031608`. This creates the read projection only; it rewrote no source, draft, caption or publication and ran no model, backfill or fixture-writing database test.

## Public read contract

`public.published_event_sources(p_generation_ids uuid[])` returns rows with exactly `generation_id uuid`, `title text` and `url text`. It accepts a nonnull, one-dimensional, one-based array of **0–100 distinct nonnull UUIDs**. A normal empty array returns no rows. Malformed dimensions, duplicate/null IDs and oversized requests raise `22023`.

Only existing published `ai_generations` identities are eligible. The reader derives event attribution from the original publication snapshots:

- Multi-choice concept publications use `private.source_concept_publications.generation_id` and the linked `source_concept_drafts.source_snapshot`, requiring the concept draft to be published.
- Older single-choice concept publications use a published draft's `published_generation_id` only when that draft has no receipt rows.
- Legacy source publications use published `source_meme_jobs.published_generation_id` and its saved source snapshot.

Every snapshot must have `kind = "event"`, a string title of 1–500 characters after trimming with at least one non-whitespace character, and a string URL no longer than 2,048 characters. URLs must start with the exact HTTPS `events.columbia.edu` host and slash; credentials, ports, fragments, whitespace, control characters and backslashes are rejected. The application validates the same event-link boundary before rendering an ordinary escaped title and external anchor.

There is one returned association per generation and exact event URL, ordered by generation ID and URL. Repeated associations use the earliest recorded publication timestamp and stable job/path/title tie-breakers. Multiple distinct event URLs for a canonically deduplicated generation are all retained. Callers must page the table RPC rather than assume a platform response-row limit contains every association.

The reader never parses private prompts or guesses event provenance from `ai_generations.situation`. It does not join mutable `source_items`, so later source text edits or recoverable deletion do not change or erase the footer belonging to an already published snapshot. Deleted generation IDs return no attribution. Unpublished drafts, news articles and non-source captions return no rows.

## Caption and rendering behavior

The joke stays in `ai_generations.caption` with its existing 280-character bound. Event titles and links are a separate presentation footer below the caption in Personal's feed card, comment dialog, direct caption page and liked-caption collection. Ordinary caption voting, keyword assignment, fingerprints, publication receipts and saved draft wording are unchanged. No prompt-chain edits or further image analysis are needed.

The Personal caller can fetch attribution in a batch after it has loaded caption IDs, preserving the existing public caption projection, vote queries, pagination and image proxy URLs. The public reader also makes attribution available for already published event memes without rewriting them or running a backfill.

## Security and scope

The new function is `STABLE SECURITY DEFINER` with an empty `search_path` and fully qualified relations. It contains only bounded validation and read queries. `EXECUTE` is explicitly revoked from `PUBLIC`, `anon`, `authenticated` and `service_role`, then granted only to `anon` and `authenticated`. No function arguments or output fields expose source IDs, user/reviewer IDs, draft options, job tokens, source bodies, private prompts, models or credentials.

The deliberate public definer projects only the title/link of an actual published event association. Read-only baseline inspection confirmed that published generation IDs are already public through `ai_generations_read` (`SELECT ... USING true` for `anon` and `authenticated`) and column-level projection grants. Anonymous callers have no `USAGE` on the private schema, so an invoker wrapper around a private definer would require broadening private-schema privileges. This proposal grants no new schema or table access and leaves existing table grants and RLS policies intact.

No publication function, caption constraint, fingerprint, existing row or application table is changed. The source-queue/recoverable-deletion workflow was independently applied under the same explicit approval and is **not a dependency**. The caption-choice upgrade remains unapplied.

## Verification and activation

Offline verification passed parsing of five PostgreSQL statements, one PL/pgSQL function and its read query with `pglast`. A read-only synthetic CTE check on the production PostgreSQL engine returned exactly seven expected associations across receipt, old-single and legacy paths; twelve unsafe URL forms, unpublished/news/invalid-title/missing-generation cases were excluded. Nine synthetic array-bound cases matched the input contract. These SELECT-only tests create no tables or stored fixtures and do not install the function. Those preparation checks verified query/input semantics; post-apply catalog verification below confirms the installed definition and execution privileges separately. No test inserts source, draft, generation or receipt fixtures in any database.


### Deployment record — applied 2026-12-12

The user explicitly approved this named read scope and the independent source workflow in production `apbmaxmpvkaltywewlsh`. Read-only migration history confirms `20261213032247`; the body hash matches preparation, the result is exactly three fields, the function is STABLE SECURITY DEFINER with an empty search path, and EXECUTE is granted only to anonymous/authenticated callers. PUBLIC and service-role execution are denied. Table/schema privileges and RLS remain unchanged, including absent anonymous private-schema USAGE. No private schema/table access was newly granted.

Both Personal/Admin production builds, all 124 Personal tests, targeted ESLint and nonincremental Personal TypeScript pass. Tests cover actual footer/liked-page rendering, existing feed projections/pagination/votes and harmless missing/error metadata behavior. The workspace and all three app contracts contain an identical verified increment for both approved migrations. An ordinary anonymous SDK call for 43 existing public generation IDs succeeded with no setup/error flag, and the empty-array API call also succeeded. Existing data contained zero published event associations; positive title/link cases are verified by synthetic SQL and SSR, without creating or publishing a live event meme. Native Admin read-only refresh verified the independent workflow controls; no Delete/Restore/Generate/Publish control was clicked. A later Needs a draft accessibility read timed out, so complete visual coverage is not claimed.

No agent-clicked source deletion/restoration, model request, publication or backfill was performed. Ordinary existing background activity may process the newly eligible queue. The independent caption-choice upgrade remains unapplied.

Post-deployment project checks completed with one expected additional anonymous public-definer finding (7 → 8) and one authenticated public-definer finding (28 → 29), both for `published_event_sources`. Its public execution is intentional and restricted to the reviewed generation-ID/title/URL projection; no private schema/table grant was introduced. Existing leaked-password (1) and multiple-policy (3) findings remained unchanged. No unrelated database setting or grant was changed to silence these checks.
