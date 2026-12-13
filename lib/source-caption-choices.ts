import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import { ProviderError } from './ai-provider';
import { ChainFailure } from './chain-diagnostics';
import { sourceContext } from './source-items';
import { callPromptChain } from './prompt-chain-client';
import { loadSourceDraftImages, revalidateSourceSuggestionImages } from './source-suggestion-catalog';
import { loadSourceCaptionKeywords, parseSourceCaptionMetadataOptions, sourceCaptionMetadataContext } from './source-caption-metadata';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type SourceCaptionChoiceDependencies = {
  call: typeof callPromptChain;
  loadImages: typeof loadSourceDraftImages;
  loadKeywords: typeof loadSourceCaptionKeywords;
  revalidateImages: typeof revalidateSourceSuggestionImages;
};
const defaults: SourceCaptionChoiceDependencies = { call: callPromptChain, loadImages: loadSourceDraftImages,
  loadKeywords: loadSourceCaptionKeywords, revalidateImages: revalidateSourceSuggestionImages };

function databaseError(code?: string): never {
  if (code === '42501') throw new HttpError(403, 'Adding caption choices requires Admin access.');
  if (['PGRST202', '42883', '42P01'].includes(code ?? '')) throw new HttpError(503, 'Adding caption choices is not enabled for this Admin panel yet.');
  if (['40001', '55P03', '22023', '23514', '23505'].includes(code ?? '')) throw new HttpError(409, 'This draft changed, is already processing, or cannot receive more choices. Refresh before trying again.');
  if (code === 'P0002') throw new HttpError(404, 'This source draft is no longer available.');
  throw new HttpError(503, 'The caption-choice upgrade could not complete this action.');
}
function invalidResult(): never { throw new HttpError(502, 'Prompt Studio returned invalid additional caption choices.'); }
function safeFailure(error: unknown): string {
  if (error instanceof ChainFailure || error instanceof HttpError || error instanceof ProviderError) return error.message.slice(0, 500);
  return 'Could not add caption choices. Existing captions are retained; retry after checking the Admin server logs.';
}

// This independent lease adds choices to an existing draft. It does not restart
// source generation, replace saved choices, or consume its three-attempt budget.
export async function runSourceCaptionChoiceUpgrade(client: SupabaseClient, jobId: string, expectedRevision: number,
  dependencies: Partial<SourceCaptionChoiceDependencies> = {}): Promise<{ draft_id: string }> {
  if (!uuid.test(jobId) || !Number.isInteger(expectedRevision) || expectedRevision < 1 || expectedRevision > 2147483647) {
    throw new HttpError(400, 'Refresh this draft before adding caption choices.');
  }
  const deps = { ...defaults, ...dependencies };
  const claimed = await client.rpc('admin_claim_source_caption_choices', { p_job_id: jobId, p_expected_revision: expectedRevision });
  if (claimed.error) databaseError(claimed.error.code);
  const token: unknown = claimed.data && typeof claimed.data === 'object' && !Array.isArray(claimed.data) ? claimed.data.token : undefined;
  if (typeof token !== 'string' || !uuid.test(token)) throw new HttpError(502, 'The caption-choice lease could not be verified.');
  try {
    const context = sourceCaptionMetadataContext(claimed.data, jobId, expectedRevision);
    const [images, keywords] = await Promise.all([deps.loadImages(client, context.options), deps.loadKeywords(client)]);
    const seedImages = new Set(context.options.map(option => option.image_id));
    const candidates = new Map(images.map(candidate => [candidate.image.id, candidate]));
    if (images.length !== seedImages.size || candidates.size !== seedImages.size || [...seedImages].some(id => !candidates.has(id))) return invalidResult();
    const templates = images.map(candidate => ({ id: candidate.image.id, name: `Meme image ${candidate.image.id}`,
      description: candidate.description.slice(0, 800).replace(/[\uD800-\uDBFF]$/, ''), required_lines: 1 }));
    const seeds = context.options.map(option => ({ image_id: option.image_id, caption: option.caption }));
    const result = await deps.call(client, '/api/v1/source-concepts', {
      chain_id: context.chain_id, revision: context.chain_revision, source_context: sourceContext(context.source_snapshot),
      templates, caption_options_per_image: 3, caption_metadata: true,
      seed_captions: seeds.map(option => ({ template_id: option.image_id, caption: option.caption })),
    });
    if (result.version !== 1 || result.chain_id !== context.chain_id || result.chain_revision !== context.chain_revision
      || typeof result.model !== 'string' || !result.model.trim() || result.model.length > 100
      || result.recommended_template_id !== context.options[0].image_id) return invalidResult();
    const concepts = parseSourceCaptionMetadataOptions(result.options, seedImages, keywords, { count: 3, seeds });
    if (concepts.length !== seedImages.size * 3
      || [...seedImages].some(id => concepts.filter(option => option.image_id === id).length !== 3)) return invalidResult();
    const pair = (option: { image_id: string; caption: string }) => `${option.image_id}\u0000${option.caption}`;
    const byPair = new Map(concepts.map(option => [pair(option), option]));
    const originalPairs = new Set(seeds.map(pair));
    const options = context.options.map(option => {
      const metadata = byPair.get(pair(option));
      if (!metadata) return invalidResult();
      return { image_id: option.image_id, image_path: option.image_path, image_updated_at: option.image_updated_at,
        caption: option.caption, reason: option.reason, style: metadata.style, keyword_ids: metadata.keyword_ids };
    });
    for (const concept of concepts) {
      if (originalPairs.has(pair(concept))) continue;
      const original = context.options.find(option => option.image_id === concept.image_id);
      if (!original) return invalidResult();
      options.push({ image_id: original.image_id, image_path: original.image_path, image_updated_at: original.image_updated_at,
        caption: concept.caption, reason: original.reason, style: concept.style, keyword_ids: concept.keyword_ids });
    }
    if (options.length !== seedImages.size * 3) return invalidResult();
    await deps.revalidateImages(client, images);
    const finished = await client.rpc('admin_finish_source_caption_choices', {
      p_job_id: jobId, p_token: token, p_options: options, p_model: result.model,
    });
    if (finished.error) databaseError(finished.error.code);
    if (typeof finished.data !== 'string' || !uuid.test(finished.data) || finished.data !== jobId) {
      throw new HttpError(502, 'The additional caption choices could not be verified.');
    }
    return { draft_id: finished.data };
  } catch (error) {
    // Only this lease can fail; a stale completion cannot overwrite another
    // worker or clear a newer lease. Retain the useful error if cleanup fails.
    try { await client.rpc('admin_fail_source_caption_choices', { p_job_id: jobId, p_token: token, p_error: safeFailure(error) }); }
    catch { /* Preserve the original failure. */ }
    throw error;
  }
}
