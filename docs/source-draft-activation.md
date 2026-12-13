# Automatic draft activation status

Updated **2026-12-12** for production Supabase project **`apbmaxmpvkaltywewlsh`**. The user approved the prepared database setup and background configuration. Both migrations are **applied and verified read-only**. The user requested password-free operation: the local browser-session worker is implemented and build/mock-verified, with user-saved chain choices and live AI/draft execution still pending. Optional cloud shipping is paused.

Approved scope and current status:

1. **Complete:** applied only [the four chain readers](../../HumorProject_personal/supabase/migrations/20261213002045_source_concept_chain_readers.sql), then [the shared draft migration](../../HumorProject_personal/supabase/migrations/20261213002050_shared_source_concept_drafts.sql). Together these installed two protected tables, guarded readers/settings/draft RPCs, and image reference protection. They do not seed accounts, sources, settings, or drafts.
2. **User selection pending:** the installed readers/settings functions enable the two selectors in Admin. The user chooses the Events and Articles chains and clicks **Save prompt choices** there. Do not initialize or seed those assignments on the user's behalf. Nothing is assigned until the choices are saved in Admin; prompts and models remain editable in Studio.
3. **Pending:** generate review drafts for every eligible source using its selected chain, including the initial backlog. Read-only preflight found **39 eligible sources: 14 articles and 25 events**, among 200 sources, with zero legacy generation jobs. Eligibility is checked again at execution time; the count can change.
4. **Local session worker implemented and build/mock-verified:** use the existing signed-in Admin session to drain eligible work after both choices are saved, without worker email/password or GitHub secrets. An Admin tab must stay open and the browser must permit the work; browser closure and Mac sleep stop reliable execution. This uses paid AI and saves one to three image/caption pairs per source. There is no ten-draft daily cap. Failed attempts are bounded to three claims per source hash; automatic retries wait 24 hours. Publishing remains a separate manual Admin action. The optional closed-browser cloud workflow is paused and unpublished.

Available saved chains to choose from in Admin:

| Source kind | Saved chain | Saved ID | Verified revision |
| --- | --- | --- | --- |
| Articles | News — Meme Concepts | `e7c06197-2937-435a-b8c5-b57b03d1ddab` | 2 |
| Events | Events — Meme Concepts | `7292cedc-f307-41fe-a552-7fbd62d173c0` | 1 |

Both chains use three editable text-only steps. No second caption chain or manual template selection is required. Runtime reads the current saved chain revision when claiming new work; existing drafts retain their recorded chain and source snapshots.

The local browser-session option requires tested local Studio/Admin code and the current signed-in Admin session, with no separate worker credentials. Admin build/160 mocked tests and Studio build/172 tests pass. Enabled selectors were verified, but final browser-worker UI verification was blocked by `cgWindowNotFound`; no live AI run is claimed. The optional cloud runner requires deployed code, default-branch workflow files and sign-in secrets listed in [the setup guide](source-draft-automation.md); it remains paused and unpublished. No credentials were created, changed or printed, and no remote code/workflow/environment mutations were performed. The database application does not save prompt choices or prove that any worker is running.

No publication, Auth/role change, Storage-content change, unrelated migration, source import, or source/image description rewrite is included. Any production changes must be verified read-only and recorded in the workspace and all three app data contracts.


Read-only post-apply verification on **2026-12-12** confirmed both recorded migrations, two RLS-enabled tables with no direct anonymous/authenticated/service-role SELECT or DML access, 25 affected function definitions with empty search paths, scoped execution grants, six indexes and 27 constraints. The 22 public/private RPC functions are executable only by authenticated callers and retain the Admin guard; public wrappers are invokers and private implementations are definers. The narrow image-reference counter is also executable by authenticated callers; the image-current helper and existing image-reference-total helper remain non-client functions. Both new tables contained zero rows immediately after setup. No chain assignments, accounts, sources, drafts, model calls, Auth/role changes, Storage-content changes or publications were created by this migration application. Security advisor findings were unchanged (four before and four after; no new findings).


Read-only runtime verification on **2026-12-12** confirmed that a fresh signed-in Admin page has enabled **Events prompt chain** and **Articles prompt chain** dropdowns and an enabled **Save prompt choices** button. Events revision 1 and News revision 2 were displayed as editable, name-preferred local selections, not saved assignments; no selection/save or AI action was performed. Opening the Events menu showed the saved Events, News and compatible local smoke-test chains. Anonymous read requests reached the installed catalog/settings/draft-list RPCs and were denied with authorization errors rather than missing-RPC errors, confirming PostgREST discovery. The signed-in page successfully read the catalog, initial settings and empty new draft list.
