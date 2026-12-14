-- Proposed for shared production project apbmaxmpvkaltywewlsh. Unapplied.
-- Apply before deploying Admin without the default controls.
begin;

set local lock_timeout = '5s';

-- Preserve compatibility with older Admin deployments. An authorized model
-- deletion may clean up its obsolete defaults without leaving orphaned rows.
alter table public.ai_model_defaults
  drop constraint ai_model_defaults_model_id_fkey,
  add constraint ai_model_defaults_model_id_fkey
    foreign key (model_id) references public.ai_models (id) on delete cascade;

-- A saved step retains its selected model until explicitly reassigned.
-- This protects unassigned chains and disabled steps as well as active chains.
alter table public.prompt_chain_steps
  drop constraint prompt_chain_steps_model_id_fkey,
  add constraint prompt_chain_steps_model_id_fkey
    foreign key (model_id) references public.ai_models (id) on delete restrict;

commit;
