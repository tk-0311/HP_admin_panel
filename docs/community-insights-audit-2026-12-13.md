# Community Insights audit

Verified **2026-12-13, America/New_York** against production Supabase project **apbmaxmpvkaltywewlsh**, using read-only catalog and aggregate queries plus application-source inspection. This reviews Admin's **Community signals** view. No application behavior, database records/schema, Auth/Storage settings or AI activity was changed.

## Result

**Partly working.** The database's current-vote contract and recent-vote query are sound, but summary fields, rating terminology and freshness do not support the intended presentation reliably.

## Current data snapshot

| Measurement | Verified value |
| --- | ---: |
| Published memes | 43 |
| Current likes | 14 |
| Current dislikes | 4 |
| Current votes | 18 |
| Approval among votes | 77.8% |
| Dislike share | 22.2% |
| Distinct voters | 4 |
| Memes with votes | 10 |
| Memes without votes | 33 (76.7%) |
| Maximum votes on one meme | 3 |
| Memes with at least five votes | 0 |
| Comments / distinct commenters | 2 / 2 |
| Memes with comments | 2 |
| Memes with keyword assignments | 17 |
| Profiles / publishing creators | 6 / 5 |
| Memes published in the last rolling seven days | 2 |
| Current votes whose creation timestamp is within seven days | 2 |

The final row is not an action-history count: votes are mutable and removals delete rows. There were zero invalid vote values and zero orphaned caption votes. The composite primary key enforces one current vote per account/caption; foreign keys maintain published-caption relationships.

## Findings

1. **Missing likes/dislikes summary fields.** `dashboard.tsx:208` consumes `analytics.likes` and `analytics.dislikes`. The live `get_admin_dashboard()` analytics JSON contains neither key. `route.ts:193` changes snake_case names to camelCase but does not add these missing values. The cards fall back to dashes, and the dislike share incorrectly falls back to 0%, despite the verified 14 likes, 4 dislikes and 22.2% dislike share. Counts must cover the entire vote table rather than the newest 500 vote rows or captions.
2. **Rating presentation is misleading.** The live function calculates `average_rating = 5 × likes / votes`, currently 3.9; users submit thumbs-up/down, not star ratings. `dashboard.tsx:208` always displays five star glyphs. Prefer approval percentage, or explicitly label a vote-derived score and render its actual value. With no feedback, show unavailable rather than a measured zero rating.
3. **Stale data.** The dashboard fetches on mount and its own generation edits/deletions (`dashboard.tsx:29,45,51–52`). Entering Community signals, voting in Personal or returning to the tab does not trigger a refresh. There is no Signals refresh control, freshness timestamp or visible-tab polling.
4. **Weak loading/failure states.** A dashboard error becomes a six-second global toast; the view has no persistent loading/error/retry/empty state. An unrelated caption-photo metadata read failure blocks all dashboard data, including feedback already returned by the RPC (`route.ts:181–182`).
5. **Recent list is current votes, not a complete reaction log.** The RPC returns the newest 500 remaining vote rows, with no pagination. All 18 current rows fit today. Vote upserts change value without changing the original creation timestamp, and removal deletes the row; there are no custom vote triggers to preserve changes. A later switched vote can therefore retain an old date.
6. **Search and terminology.** The visible Like/Dislike words are not searchable as signal labels: the search covers voter, caption and numeric value only (`dashboard.tsx:55`). The Creator column actually contains the voter, and Score is `1/-1` (`dashboard.tsx:210`). Rename them Voter and Vote, or remove the redundant score.
7. **Regression coverage is missing.** The existing dashboard test fixture supplies no ratings and no likes/dislikes summary fields. It checks general dashboard content but does not assert Community signal totals, percentages, star semantics or refresh behavior. A passing build/test suite does not establish correctness of those cards.

The live dashboard function body was compared with the local migration `20261003000000_add_user_roles_and_admin_dashboard.sql`; the relevant response/formulas match. The function is STABLE, admin-guarded, with an empty search path. No signed-in account was impersonated to invoke it; direct read-only aggregates independently verified the underlying values.

## Useful additions

| Priority | Insight | Existing data supports | Limits |
| --- | --- | --- | --- |
| 1 | Feedback coverage / Needs feedback | Rated/unrated meme counts and an unvoted-meme review list | No votes is lack of feedback, not evidence that a meme is unfunny. Currently 33 of 43 have none. |
| 2 | Top memes and image/caption combinations | Likes, dislikes, approval, vote/comment counts; compare published captions using the same saved image | Always show the sample size. No current meme has five votes. Equal exposure is not measured. |
| 3 | Humor style and topic performance | Dry/absurd/wholesome styles and assigned keywords, with caption/vote counts | Only 17 of 43 currently have keyword assignments; disclose coverage. Do not double-count multi-keyword memes in an overall total. |
| 4 | News, Events and prompt revision performance | Saved publication source/chain/revision provenance joined to feedback | Use snapshots, not current chain assignments. Report unlinked coverage and deduplicate memes associated with multiple sources/chains. |
| 5 | Community participation | Distinct voters, commenters, publishers and overlapping participants | These count stored participating accounts, not all visitors, DAU or retention. |

Impressions/views, event-link clicks, shares and browser/session events are not in the verified community data contract. Likes per view, click-through rate, exposure-adjusted engagement and visitor retention need new tracking. Full historical vote trends need an append-only action history; current vote rows cannot reconstruct removed/switched actions. These additions are recommendations, not implemented changes.

Recommended order: correct the existing counts and rating labels; add refresh/error states; then add feedback coverage and sample-aware comparisons. No database setup or backfill is authorized by this audit request.
