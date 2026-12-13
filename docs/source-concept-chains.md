# Text-only source concept chain readers

Applied and verified read-only on **2026-12-12** in production Supabase project **`apbmaxmpvkaltywewlsh`** after explicit user approval: [migration `20261213002045_source_concept_chain_readers`](../../HumorProject_personal/supabase/migrations/20261213002045_source_concept_chain_readers.sql). Its source was originally prepared as `20261212233933` and renamed to match the recorded version. This migration installed only four guarded read-only functions and their execution grants; no chain/configuration row, model call, app assignment, draft or publication was created.

The existing source caption-chain readers require image input on the first active step. A separate text-only concept chain therefore needs its own reader contract. Existing caption readers and source-generation claims remain unchanged.

| Public RPC | Private implementation | Result |
| --- | --- | --- |
| `admin_list_source_concept_chains()` | `private.admin_list_source_concept_chains()` | `{chains:[{id,name,revision}]}`, ordered by name and ID; an empty catalog returns `chains:[]`. |
| `admin_get_source_concept_chain(p_chain_id uuid)` | `private.admin_get_source_concept_chain(uuid)` | Canonical chain `{id,name,description,revision,steps}` with enabled steps ordered by their saved position. Missing chains raise `P0002`; incompatible chains raise `22023`. |

Each returned step contains `id`, `position`, `title`, `prompt`, `model_id`, `model`, `include_image`, `output_type`, and `enabled`, matching the existing canonical step JSON. Both readers require **1–20 enabled steps**, with every enabled step using `include_image=false`, `output_type='text'`, and a non-null `model_id` that exists in `public.ai_models`. Disabled steps are ignored. Compatibility is determined from saved configuration, with no hardcoded chain names, chain IDs, model names, or app assignment.

Both private functions are STABLE SECURITY DEFINER with an empty search path and begin by calling the existing `private.source_require_admin()` JWT/Admin guard. Their public wrappers are STABLE SECURITY INVOKER with an empty search path. Execution is revoked from `PUBLIC`, `anon`, and `service_role` and granted to `authenticated` on all four functions; authorization still runs inside each guarded implementation. No direct table grants, RLS policies, roles or editable Studio permissions are changed.

The Admin selectors use the installed list RPC, and Studio loads the selected canonical chain through the installed get RPC. These readers expose configuration only: they do not validate provider credential readiness, execute prompts, spend an allowance, save suggestions/drafts, or establish an Admin connection. Those application actions remain separate from this migration.

The approved application scope was only the named migration's **four functions and their execution grants** in the specified production project. It adds no tables, indexes, seeds, assignments, model registrations, Auth changes, Storage changes, or data updates. It depends on the existing source Admin guard, canonical chain/step tables, and model registry; do not apply unrelated pending migrations to satisfy those dependencies without their own approval.

Offline PostgreSQL SQL/PL/pgSQL parsing and static review passed: eight top-level statements, four functions, two guarded procedural bodies, matching compatibility filters, and no mutating statements inside the readers. Post-apply read-only catalogs confirmed both public/private pairs, their STABLE security/search-path properties and authenticated-only execution; the existing Admin guard requires a verified identity and Admin role. The schema check is separate from live provider execution and caller deployment. No fixture-writing database tests were run.


Read-only runtime verification on **2026-12-12** confirmed that a fresh signed-in Admin page has enabled **Events prompt chain** and **Articles prompt chain** dropdowns and an enabled **Save prompt choices** button. Events revision 1 and News revision 2 were displayed as editable, name-preferred local selections, not saved assignments; no selection/save or AI action was performed. Opening the Events menu showed the saved Events, News and compatible local smoke-test chains. Anonymous read requests reached the installed catalog/settings/draft-list RPCs and were denied with authorization errors rather than missing-RPC errors, confirming PostgREST discovery. The signed-in page successfully read the catalog, initial settings and empty new draft list.
