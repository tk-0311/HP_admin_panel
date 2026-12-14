import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';

type SourceChainStep = {
  id: string;
  position: number;
  title: string;
  prompt: string;
  model: string;
  variables: string[];
};

export type SourceChainDetail = {
  id: string;
  name: string;
  description: string;
  revision: number;
  canEditInStudio: boolean;
  steps: SourceChainStep[];
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidChain();
  return value as Record<string, unknown>;
}

function invalidChain() {
  return new HttpError(502, 'The prompt chain returned invalid details.');
}

function parseChain(value: unknown, chainId: string): Omit<SourceChainDetail, 'canEditInStudio'> {
  const { id, name, description, revision, steps } = record(value);
  if (id !== chainId || typeof name !== 'string' || !name.trim() || typeof description !== 'string'
    || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1
    || !Array.isArray(steps) || steps.length < 1 || steps.length > 20) throw invalidChain();

  let lastPosition = -1;
  const ordered = steps.map((step): SourceChainStep => {
    const { id, position, title, prompt, model, enabled, include_image, output_type } = record(step);
    if (typeof id !== 'string' || typeof title !== 'string' || !title.trim()
      || typeof prompt !== 'string' || !prompt.trim() || typeof model !== 'string' || !model.trim()
      || typeof position !== 'number' || !Number.isInteger(position) || position <= lastPosition || position > 19
      || enabled !== true || include_image !== false || output_type !== 'text') throw invalidChain();
    lastPosition = position;
    // Match the placeholder grammar used by Prompt Studio's source concept runner.
    const variables = [...new Set(prompt.match(/\{\{(?:input|previous|step:\d+)\}\}/g) ?? [])];
    return { id, position, title, prompt, model, variables };
  });

  return { id, name, description, revision, steps: ordered };
}

async function canEditInStudio(client: Pick<SupabaseClient, 'rpc'>): Promise<boolean> {
  try {
    const { data, error } = await client.rpc('prompt_studio_is_superadmin');
    return !error && data === true;
  } catch {
    return false;
  }
}

export async function loadSourceChainDetail(client: Pick<SupabaseClient, 'rpc'>, chainId: string): Promise<SourceChainDetail> {
  const { data, error } = await client.rpc('admin_get_source_concept_chain', { p_chain_id: chainId });
  if (error) {
    switch (error.code) {
      case '42501': throw new HttpError(403, 'Admin access is required to view the prompt chain.');
      case 'P0002': throw new HttpError(404, 'This prompt chain no longer exists.');
      case '22023': throw new HttpError(409, 'This prompt chain can no longer be used for News & Events drafts.');
      case 'PGRST202':
      case '42883': throw new HttpError(503, 'Prompt chain details are unavailable. Refresh and try again.');
      default: throw new HttpError(502, 'Could not load the prompt chain. Please retry.');
    }
  }
  const chain = parseChain(data, chainId);
  return { ...chain, canEditInStudio: await canEditInStudio(client) };
}
