import type { SupabaseClient } from '@supabase/supabase-js';
import { imageFileError } from './caption-generation';
import type { LibraryImage } from './image-library';
import { getSavedImage, ImageSelectionError, savedImagePreview, type SavedImage } from './saved-images';
import { HttpError } from './server';

const PAGE_SIZE = 24;
const MAX_PAGES = 5;
const MAX_CANDIDATES = 100;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash = /^[a-f0-9]{64}$/;
const schemaErrors = new Set(['42P01', '42703', '42883', 'PGRST200', 'PGRST202', 'PGRST204', 'PGRST205']);

export type SourceSuggestionCandidate = { image: SavedImage; imageHash: string; description: string };
export type SourceSuggestionCatalog = {
  candidates: SourceSuggestionCandidate[];
  scanned: number;
  total: number;
  missingDescriptionCount: number;
  partialCatalog: boolean;
};

function invalidCatalog(): never {
  throw new HttpError(502, 'The saved-image suggestion catalog returned invalid data.');
}

// PostgreSQL uses microseconds; Date.parse alone would treat two different
// object versions within one millisecond as identical.
function imageVersion(value: unknown): string {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  const seconds = match ? Date.parse(`${match[1]}${match[3]}`) : NaN;
  if (!match || !Number.isFinite(seconds)) return invalidCatalog();
  return `${seconds}:${(match[2] ?? '').padEnd(6, '0')}`;
}

function libraryImage(value: unknown): LibraryImage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidCatalog();
  const image = value as LibraryImage;
  if (typeof image.id !== 'string' || !uuid.test(image.id)
    || typeof image.name !== 'string' || !image.name || image.name.length > 2000 || image.name.includes('\u0000')
    || !['caption-images', 'profile-photos', 'profile pictures'].includes(image.bucket)
    || image.size !== null && (!Number.isSafeInteger(image.size) || image.size < 0)
    || image.mime !== null && typeof image.mime !== 'string') return invalidCatalog();
  imageVersion(image.updatedAt);
  return image;
}

function eligibleImage(image: { bucket: string; size: number | null; mime: string | null }): boolean {
  return image.bucket === 'caption-images' && image.size !== null && image.mime !== null
    && imageFileError(image.size, image.mime) === null;
}

async function currentDescriptions(client: SupabaseClient, images: Pick<LibraryImage, 'id' | 'updatedAt'>[]): Promise<Map<string, { imageHash: string; description: string }>> {
  const result = new Map<string, { imageHash: string; description: string }>();
  if (!images.length) return result;
  const versions = new Map(images.map(image => [image.id.toLowerCase(), imageVersion(image.updatedAt)]));
  const { data, error } = await client.from('caption_image_description_sources')
    .select('image_id,image_updated_at,image_hash,caption_image_descriptions!inner(description)').in('image_id', [...versions.keys()]);
  if (error) throw new HttpError(schemaErrors.has(error.code) ? 503 : 502, 'Saved image descriptions could not be loaded. Please try again.');
  if (!Array.isArray(data) || data.length > PAGE_SIZE) return invalidCatalog();
  const seen = new Set<string>();
  for (const row of data) {
    if (!row || typeof row !== 'object' || typeof row.image_id !== 'string') return invalidCatalog();
    const id = row.image_id.toLowerCase();
    if (!versions.has(id)) continue;
    if (seen.has(id)) return invalidCatalog();
    seen.add(id);
    if (imageVersion(row.image_updated_at) !== versions.get(id)) continue;
    const cached = row.caption_image_descriptions as unknown;
    const description = cached && typeof cached === 'object' && !Array.isArray(cached)
      ? (cached as { description?: unknown }).description : undefined;
    if (typeof row.image_hash !== 'string' || !hash.test(row.image_hash)
      || typeof description !== 'string' || !description.trim() || description.length > 10000 || description.includes('\u0000')) return invalidCatalog();
    result.set(id, { imageHash: row.image_hash, description: description.trim() });
  }
  return result;
}

// The caller supplies the already verified Admin JWT client. Every operation is
// a metadata/cache read; descriptions are never generated or saved here.
export async function loadSourceSuggestionCatalog(client: SupabaseClient, userId: string): Promise<SourceSuggestionCatalog> {
  if (typeof userId !== 'string' || !uuid.test(userId)) throw new HttpError(401, 'Sign in again before requesting meme suggestions.');
  const candidates: SourceSuggestionCandidate[] = [];
  const seenIds = new Set<string>(), seenHashes = new Set<string>();
  let scanned = 0, total = 0, missingDescriptionCount = 0, partialCatalog = false;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const offset = page * PAGE_SIZE;
    const { data, error } = await client.rpc('admin_list_storage_images', { p_bucket: 'caption-images', p_search: '', p_offset: offset });
    if (error) throw new HttpError(schemaErrors.has(error.code) ? 503 : 502, 'The saved-image suggestion catalog could not be loaded. Please try again.');
    if (!data || !Array.isArray(data.images) || data.images.length > PAGE_SIZE
      || !Number.isSafeInteger(data.total) || data.total < 0 || data.offset !== offset || data.limit !== PAGE_SIZE) return invalidCatalog();
    if (page && total !== data.total) partialCatalog = true;
    total = Math.max(total, data.total);
    const images = (data.images as unknown[]).map(libraryImage);
    const unique = new Map<string, LibraryImage>();
    for (const image of images) {
      const id = image.id.toLowerCase();
      if (!seenIds.has(id) && !unique.has(id) && eligibleImage(image)) unique.set(id, image);
    }
    const descriptions = await currentDescriptions(client, [...unique.values()]);
    for (const image of images) {
      scanned += 1;
      const id = image.id.toLowerCase();
      if (seenIds.has(id)) { partialCatalog = true; continue; }
      seenIds.add(id);
      if (!eligibleImage(image)) continue;
      const cached = descriptions.get(id);
      if (!cached) { missingDescriptionCount += 1; continue; }
      if (seenHashes.has(cached.imageHash)) continue;
      seenHashes.add(cached.imageHash);
      const saved: SavedImage = {
        id, bucket: 'caption-images', name: image.name, size: image.size!, mime: image.mime!, updatedAt: image.updatedAt,
        owned: image.name.split('/')[0].toLowerCase() === userId.toLowerCase(), previewUrl: savedImagePreview({ id, updatedAt: image.updatedAt }),
      };
      candidates.push({ image: saved, imageHash: cached.imageHash, description: cached.description });
      if (candidates.length === MAX_CANDIDATES) {
        return { candidates, scanned, total, missingDescriptionCount, partialCatalog: partialCatalog || scanned < total || scanned < offset + images.length };
      }
    }
    if (!images.length || offset + images.length >= data.total) break;
  }
  return { candidates, scanned, total, missingDescriptionCount, partialCatalog: partialCatalog || scanned < total };
}

// Recommendations can finish after a saved image is replaced or deleted.
// Re-read only the final (up to three) picks before returning them to the UI.
export async function revalidateSourceSuggestionImages(client: SupabaseClient, candidates: SourceSuggestionCandidate[]): Promise<void> {
  if (!Array.isArray(candidates) || candidates.length > 3) return invalidCatalog();
  await Promise.all(candidates.map(async candidate => {
    let current: SavedImage;
    try { current = await getSavedImage(client, candidate.image.id); }
    catch (error) {
      if (error instanceof ImageSelectionError && error.status === 404) throw new HttpError(409, 'A recommended image changed. Refresh the suggestions.');
      throw new HttpError(502, 'The recommended images could not be verified. Please try again.');
    }
    libraryImage(current);
    if (current.id.toLowerCase() !== candidate.image.id.toLowerCase() || current.bucket !== 'caption-images'
      || current.name !== candidate.image.name || current.mime !== candidate.image.mime || current.size !== candidate.image.size
      || imageVersion(current.updatedAt) !== imageVersion(candidate.image.updatedAt)) {
      throw new HttpError(409, 'A recommended image changed. Refresh the suggestions.');
    }
  }));
}

// Classification must retain the draft's exact images, including older images
// outside the bounded recommendation catalog and duplicate-content objects.
export async function loadSourceDraftImages(client: SupabaseClient,
  options: { image_id: string; image_path: string; image_updated_at: string }[]): Promise<SourceSuggestionCandidate[]> {
  const selected = new Map(options.map(option => [option.image_id, option]));
  if (selected.size < 1 || selected.size > 3) return invalidCatalog();
  const images = await Promise.all([...selected.values()].map(async option => {
    const image = await getSavedImage(client, option.image_id);
    libraryImage(image);
    if (!eligibleImage(image) || image.name !== option.image_path
      || imageVersion(image.updatedAt) !== imageVersion(option.image_updated_at)) {
      throw new HttpError(409, 'A saved draft image changed. Refresh before assigning caption keywords.');
    }
    return image;
  }));
  const descriptions = await currentDescriptions(client, images);
  return images.map(image => {
    const cached = descriptions.get(image.id.toLowerCase());
    if (!cached) throw new HttpError(409, 'A saved draft image needs a current description. Fill descriptions in Images first.');
    return { image, ...cached };
  });
}
