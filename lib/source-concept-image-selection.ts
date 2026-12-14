import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import type { SourceSuggestionCandidate } from './source-suggestion-catalog';

type UsageRow = { image_id: string; use_count: number };

async function recentImageUsage(client: SupabaseClient, ids: string[]): Promise<Map<string, number>> {
  const { data, error } = await client.rpc('admin_source_image_recent_usage', { p_image_ids: ids }).abortSignal(AbortSignal.timeout(5000));
  if (error && ['PGRST202', '42883'].includes(error.code)) return new Map();
  if (error) throw new HttpError(error.code === '42501' ? 403 : 503, 'Recent meme image usage could not be loaded. Please retry generation.');

  const requested = new Set(ids);
  const counts = new Map<string, number>();
  const invalid = () => new HttpError(502, 'The recent meme image usage response could not be verified.');
  if (!Array.isArray(data) || data.length !== requested.size) throw invalid();
  for (const value of data) {
    const row = value as Partial<UsageRow> | null;
    if (!row || typeof row !== 'object' || typeof row.image_id !== 'string' || !requested.has(row.image_id) || counts.has(row.image_id)
      || typeof row.use_count !== 'number' || !Number.isSafeInteger(row.use_count) || row.use_count < 0) throw invalid();
    counts.set(row.image_id, row.use_count);
  }
  return counts;
}

export async function sourceConceptImageSelection(client: SupabaseClient, source_context: string, candidates: SourceSuggestionCandidate[]) {
  const image_selection = 'compatibility_first' as const;
  const counts = await recentImageUsage(client, candidates.map(candidate => candidate.image.id));
  const templates = candidates.map(candidate => ({
    id: candidate.image.id,
    name: `Meme image ${candidate.image.id}`,
    description: candidate.description.slice(0, 800).replace(/[\uD800-\uDBFF]$/, ''),
    required_lines: 1,
    recent_use_count: counts.get(candidate.image.id) ?? 0,
  }));
  // Keep room for Studio's caption metadata and keyword catalog in the starting input.
  while (JSON.stringify({ source_context, image_selection, templates }).length > 30000 && templates.length > 1) templates.pop();
  return { image_selection, templates };
}
