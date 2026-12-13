import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import { sourceContext } from './source-items';
import { callPromptChain } from './prompt-chain-client';
import { loadSourceDraftImages, revalidateSourceSuggestionImages } from './source-suggestion-catalog';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type SourceCaptionStyle = 'dry' | 'wholesome' | 'absurd';
export type SourceCaptionKeyword = { id: string; name: string; description: string; active: boolean };
export type SourceCaptionMetadata = { style: SourceCaptionStyle; keyword_ids: string[] };
type DraftOption = { image_id: string; image_path: string; image_updated_at: string; caption: string; reason: string };
export type SourceCaptionMetadataContext = { id: string; revision: number; options: DraftOption[];
  source_snapshot: Record<string, unknown>; chain_id: string; chain_revision: number };
type MetadataConcept = SourceCaptionMetadata & { image_id: string; caption: string; reason: string };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, fields: string[]) => Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const identity = (caption: string) => caption.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ');
function badMetadata(): never { throw new HttpError(502, 'Prompt Studio returned invalid caption styles or keywords.'); }

export async function loadSourceCaptionKeywords(client: SupabaseClient): Promise<SourceCaptionKeyword[]> {
  const { data, error } = await client.rpc('admin_list_meme_keywords');
  if (error) throw new HttpError(error.code === '42501' ? 403 : 503, 'Caption keywords could not be loaded. Please retry.');
  if (!object(data) || !Array.isArray(data.keywords) || data.keywords.length > 500) return badMetadata();
  const seen = new Set<string>();
  return data.keywords.map(row => {
    if (!object(row) || typeof row.id !== 'string' || !uuid.test(row.id) || seen.has(row.id.toLowerCase())
      || typeof row.name !== 'string' || !row.name.trim() || [...row.name].length > 32
      || typeof row.description !== 'string' || !row.description.trim() || [...row.description].length > 220
      || !(row.name + row.description).isWellFormed() || /\u0000/u.test(row.name + row.description)
      || typeof row.active !== 'boolean') return badMetadata();
    seen.add(row.id.toLowerCase());
    return { id: row.id.toLowerCase(), name: row.name, description: row.description, active: row.active };
  });
}

export function sourceCaptionTexts(value: unknown, expectedCount?: number): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 9 || expectedCount !== undefined && value.length !== expectedCount) {
    throw new HttpError(400, 'Keep one caption for every saved option.');
  }
  const captions = value.map(caption => {
    if (typeof caption !== 'string' || !caption.trim() || !caption.isWellFormed() || [...caption.trim()].length > 280
      || /[\r\n\u2028\u2029\u0000]/u.test(caption)) throw new HttpError(400, 'Keep captions on one line, up to 280 characters each.');
    return caption.trim();
  });
  if (new Set(captions.map(identity)).size !== captions.length) throw new HttpError(400, 'Keep every caption distinct.');
  return captions;
}

export function parseSourceCaptionMetadataOptions(value: unknown, allowedImages: Set<string>,
  catalog: SourceCaptionKeyword[], options: { count?: 1 | 3; existing?: { image_id: string; caption: string }[];
    seeds?: { image_id: string; caption: string }[] } = {}): MetadataConcept[] {
  if (options.existing && options.seeds) return badMetadata();
  const seedGroups = new Map<string, string[]>();
  for (const seed of options.seeds ?? []) seedGroups.set(seed.image_id, [...(seedGroups.get(seed.image_id) ?? []), seed.caption]);
  if (options.seeds && (seedGroups.size !== allowedImages.size || [...seedGroups.keys()].some(id => !allowedImages.has(id)))) return badMetadata();
  if (!Array.isArray(value) || value.length < 1 || value.length > Math.min(3, allowedImages.size)) return badMetadata();
  const allowedKeywords = new Set(catalog.filter(keyword => keyword.active).map(keyword => keyword.id));
  const seenImages = new Set<string>(), seenCaptions = new Set<string>();
  const result = value.flatMap((group, imageIndex) => {
    if (!object(group) || !keys(group, ['template_id', 'reasoning', 'caption_options'])
      || typeof group.template_id !== 'string' || !allowedImages.has(group.template_id) || seenImages.has(group.template_id)
      || typeof group.reasoning !== 'string' || !group.reasoning.trim() || !group.reasoning.isWellFormed()
      || [...group.reasoning.trim()].length > 400 || group.reasoning.includes('\u0000')
      || !Array.isArray(group.caption_options) || group.caption_options.length < 1 || group.caption_options.length > 3
      || !options.existing && group.caption_options.length !== (options.count ?? 3)
      || options.seeds && (group.template_id !== [...seedGroups.keys()][imageIndex] || group.caption_options.length !== 3)) return badMetadata();
    seenImages.add(group.template_id);
    const imageId = group.template_id, reason = group.reasoning.trim();
    return group.caption_options.map((option, captionIndex) => {
      const seed = seedGroups.get(imageId)?.[captionIndex];
      if (!object(option) || !keys(option, ['caption', 'style', 'keyword_ids'])
        || typeof option.caption !== 'string' || !option.caption.trim() || !option.caption.isWellFormed()
        || /[\r\n\u2028\u2029\u0000]/u.test(option.caption) || [...option.caption.trim()].length > 280
        || !options.existing && seed === undefined && option.caption.normalize('NFKC').trim().split(/\s+/u).length > 7
        || seed !== undefined && option.caption !== seed
        || typeof option.style !== 'string' || !['dry', 'wholesome', 'absurd'].includes(option.style)
        || !Array.isArray(option.keyword_ids) || option.keyword_ids.length > 4
        || option.keyword_ids.some(id => typeof id !== 'string' || !allowedKeywords.has(id))
        || new Set(option.keyword_ids).size !== option.keyword_ids.length || seenCaptions.has(identity(option.caption.trim()))) return badMetadata();
      const caption = options.existing || seed !== undefined ? option.caption : option.caption.trim();
      seenCaptions.add(identity(caption.trim()));
      return { image_id: imageId, caption, reason, style: option.style as SourceCaptionStyle, keyword_ids: option.keyword_ids as string[] };
    });
  });
  if (options.seeds && seenImages.size !== seedGroups.size) return badMetadata();
  if (!options.existing) return result;
  if (result.length !== options.existing.length) return badMetadata();
  const pairs = new Map(result.map(option => [`${option.image_id}\u0000${option.caption}`, option]));
  // Classification can group an interleaved draft for transport, but its saved
  // option positions and human wording must remain exactly the same.
  return options.existing.map(option => {
    const match = pairs.get(`${option.image_id}\u0000${option.caption}`);
    if (!match) return badMetadata();
    return match;
  });
}

export function sourceCaptionMetadataContext(value: unknown, jobId: string, revision: number): SourceCaptionMetadataContext {
  if (!object(value) || value.id !== jobId || !Number.isInteger(value.revision) || value.revision !== revision
    || typeof value.chain_id !== 'string' || !uuid.test(value.chain_id) || !Number.isInteger(value.chain_revision)
    || Number(value.chain_revision) < 1 || Number(value.chain_revision) > 2147483647
    || !object(value.source_snapshot) || !['article', 'event'].includes(String(value.source_snapshot.kind))
    || !Array.isArray(value.options) || value.options.length < 1 || value.options.length > 9) {
    throw new HttpError(value && object(value) && value.revision !== revision ? 409 : 502, 'This draft changed or its caption context is unavailable. Refresh before continuing.');
  }
  const versions = new Map<string, string>(), counts = new Map<string, number>();
  for (const option of value.options) {
    if (!object(option) || typeof option.image_id !== 'string' || !uuid.test(option.image_id)
      || typeof option.image_path !== 'string' || !option.image_path || option.image_path.length > 200
      || typeof option.image_updated_at !== 'string' || !Number.isFinite(Date.parse(option.image_updated_at))
      || typeof option.reason !== 'string' || !option.reason.trim() || [...option.reason].length > 400) return badMetadata();
    const version = JSON.stringify([option.image_path, option.image_updated_at]);
    if (versions.has(option.image_id) && versions.get(option.image_id) !== version) return badMetadata();
    versions.set(option.image_id, version); counts.set(option.image_id, (counts.get(option.image_id) ?? 0) + 1);
  }
  if (versions.size > 3 || [...counts.values()].some(count => count > 3)) return badMetadata();
  sourceCaptionTexts(value.options.map(option => (option as Record<string, unknown>).caption));
  return value as unknown as SourceCaptionMetadataContext;
}

type ClassificationDependencies = {
  call: typeof callPromptChain; loadImages: typeof loadSourceDraftImages;
  loadKeywords: typeof loadSourceCaptionKeywords; revalidateImages: typeof revalidateSourceSuggestionImages;
};
export async function classifySourceDraftCaptions(client: SupabaseClient, context: SourceCaptionMetadataContext, captions: string[],
  dependencies: Partial<ClassificationDependencies> = {}): Promise<SourceCaptionMetadata[]> {
  const deps = { call: callPromptChain, loadImages: loadSourceDraftImages, loadKeywords: loadSourceCaptionKeywords,
    revalidateImages: revalidateSourceSuggestionImages, ...dependencies };
  const copy = sourceCaptionTexts(captions, context.options.length);
  const [images, keywords] = await Promise.all([deps.loadImages(client, context.options), deps.loadKeywords(client)]);
  const templates = images.map(candidate => ({ id: candidate.image.id, name: `Meme image ${candidate.image.id}`,
    description: candidate.description.slice(0, 800).replace(/[\uD800-\uDBFF]$/, ''), required_lines: 1 }));
  const existing = context.options.map((option, index) => ({ image_id: option.image_id, caption: copy[index] }));
  const result = await deps.call(client, '/api/v1/source-concepts', { chain_id: context.chain_id, revision: context.chain_revision,
    source_context: sourceContext(context.source_snapshot), templates, caption_options_per_image: 3, caption_metadata: true,
    existing_captions: existing.map(option => ({ template_id: option.image_id, caption: option.caption })) });
  if (result.version !== 1 || result.chain_id !== context.chain_id || result.chain_revision !== context.chain_revision
    || typeof result.model !== 'string' || !result.model.trim() || result.model.length > 100
    || result.recommended_template_id !== existing[0].image_id) return badMetadata();
  const metadata = parseSourceCaptionMetadataOptions(result.options, new Set(templates.map(template => template.id)), keywords, { existing });
  await deps.revalidateImages(client, images);
  return metadata.map(({ style, keyword_ids }) => ({ style, keyword_ids }));
}
