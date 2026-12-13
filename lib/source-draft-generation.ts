import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import { sourceContext } from './source-items';
import { callPromptChain } from './prompt-chain-client';
import { loadSourceSuggestionCatalog, revalidateSourceSuggestionImages } from './source-suggestion-catalog';
import { parseSourceConceptOptions } from './source-suggestions-server';
import { loadSourceCaptionKeywords, parseSourceCaptionMetadataOptions, type SourceCaptionMetadata } from './source-caption-metadata';

export type SourceConceptClaim = {
  id: string; token: string; source_snapshot: Record<string, unknown>; chain_id: string; chain_revision: number;
};
export type SourceDraftGenerationDependencies = {
  call: typeof callPromptChain;
  loadCatalog: typeof loadSourceSuggestionCatalog;
  revalidateImages: typeof revalidateSourceSuggestionImages;
  loadCapabilities: typeof sourceDraftCapabilities;
  loadKeywords: typeof loadSourceCaptionKeywords;
};
export type SourceDraftCapabilities = { captionOptionsPerImage: 1 | 3; captionMetadata: boolean; captionChoiceUpgrades?: boolean };
export async function sourceDraftCapabilities(client: SupabaseClient): Promise<SourceDraftCapabilities> {
  const { data, error } = await client.rpc('admin_get_source_draft_capabilities');
  if (error && ['PGRST202', '42883'].includes(error.code)) return { captionOptionsPerImage: 1, captionMetadata: false };
  if (error) throw new HttpError(error.code === '42501' ? 403 : 503, 'Caption choices could not be configured for this draft. Please retry.');
  if (data?.caption_options_per_image !== 3 || data.max_images !== 3 || data.max_options !== 9) {
    throw new HttpError(502, 'The caption-choice configuration returned invalid data.');
  }
  if (data.caption_metadata !== undefined && typeof data.caption_metadata !== 'boolean') throw new HttpError(502, 'The caption metadata configuration returned invalid data.');
  if (data.caption_choice_upgrades !== undefined && typeof data.caption_choice_upgrades !== 'boolean') throw new HttpError(502, 'The caption upgrade configuration returned invalid data.');
  return { captionOptionsPerImage: 3, captionMetadata: data.caption_metadata === true,
    ...(data.caption_choice_upgrades !== undefined ? { captionChoiceUpgrades: data.caption_choice_upgrades === true } : {}) };
}
export async function sourceDraftCaptionCount(client: SupabaseClient): Promise<1 | 3> {
  return (await sourceDraftCapabilities(client)).captionOptionsPerImage;
}
const defaults: SourceDraftGenerationDependencies = {
  call: callPromptChain, loadCatalog: loadSourceSuggestionCatalog, revalidateImages: revalidateSourceSuggestionImages,
  loadCapabilities: sourceDraftCapabilities, loadKeywords: loadSourceCaptionKeywords,
};

// The database claim owns source eligibility, the selected kind assignment and
// the chain revision. Finalization checks the lease and source facts again.
export async function generateSourceDraftConcepts(client: SupabaseClient, userId: string, job: SourceConceptClaim,
  dependencies: Partial<SourceDraftGenerationDependencies> = {}) {
  const deps = { ...defaults, ...dependencies };
  const capabilities = await deps.loadCapabilities(client), captionCount = capabilities.captionOptionsPerImage;
  const keywords = capabilities.captionMetadata ? await deps.loadKeywords(client) : [];
  const catalog = await deps.loadCatalog(client, userId);
  // Match the existing guarded image publisher's path and extension contract
  // before spending a model call on a pair that could never be published.
  const available = catalog.candidates.filter(candidate => candidate.image.name.length <= 200 && /\.(jpg|png|webp)$/.test(candidate.image.name));
  if (!available.length) throw new HttpError(409, 'No described, publishable meme images are available. Add images and fill their descriptions in Images before generating drafts.');
  const context = sourceContext(job.source_snapshot);
  const templates = available.map(candidate => ({ id: candidate.image.id, name: `Meme image ${candidate.image.id}`,
    description: candidate.description.slice(0, 800).replace(/[\uD800-\uDBFF]$/, ''), required_lines: 1 }));
  while (JSON.stringify({ source_context: context, templates }).length > 30000 && templates.length > 1) templates.pop();
  const supplied = new Set(templates.map(template => template.id));
  const candidates = new Map(available.filter(candidate => supplied.has(candidate.image.id)).map(candidate => [candidate.image.id, candidate]));
  const result = await deps.call(client, '/api/v1/source-concepts', {
    chain_id: job.chain_id, revision: job.chain_revision, source_context: context, templates,
    ...(captionCount === 3 ? { caption_options_per_image: 3 } : {}),
    ...(capabilities.captionMetadata ? { caption_metadata: true } : {}),
  });
  if (result.version !== 1 || result.chain_id !== job.chain_id || result.chain_revision !== job.chain_revision
    || typeof result.model !== 'string' || !result.model.trim() || result.model.length > 100) {
    throw new HttpError(502, 'Prompt Studio returned an invalid draft chain result.');
  }
  if (!Array.isArray(result.options) || result.options.some(option => !option || typeof option !== 'object'
    || (Array.isArray(option.caption_options) ? option.caption_options.length !== captionCount : captionCount !== 1))) {
    throw new HttpError(502, 'Prompt Studio returned the wrong number of caption choices.');
  }
  const concepts: ({ image_id: string; caption: string; reason: string } & Partial<SourceCaptionMetadata>)[] = capabilities.captionMetadata
    ? parseSourceCaptionMetadataOptions(result.options, supplied, keywords, { count: captionCount })
    : parseSourceConceptOptions(result.options, supplied);
  if (result.recommended_template_id !== concepts[0].image_id) throw new HttpError(502, 'Prompt Studio returned an invalid recommended image.');
  await deps.revalidateImages(client, [...new Set(concepts.map(concept => concept.image_id))].map(imageId => candidates.get(imageId)!));
  return { model: result.model, recommended_image_id: concepts[0].image_id,
    options: concepts.map(concept => {
      const image = candidates.get(concept.image_id)!.image;
      return { image_id: image.id, image_path: image.name, image_updated_at: image.updatedAt, caption: concept.caption, reason: concept.reason,
        ...(concept.style && concept.keyword_ids ? { style: concept.style, keyword_ids: concept.keyword_ids } : {}) };
    }) };
}
