export const IMAGE_BUCKETS = ['caption-images', 'profile-photos', 'profile pictures'] as const;
export type ImageBucket = typeof IMAGE_BUCKETS[number];
export type LibraryImage = { id: string; bucket: ImageBucket; name: string; size: number | null; mime: string | null; createdAt: string; updatedAt: string; references: number; description?: string | null };
export type ImageLinkedRecord = { kind: 'caption' | 'draft' | 'profile' | 'post' | 'chain_run' | 'chain_step'; position?: number | null; id: string; creator: string; createdAt: string | null; status: string; content: string | null; style: string | null; captions: string[] | null; publishedId: string | null; truncated: boolean };
export function replacementImageUuid(value: string): string {
  const id = value.trim().replace(/\.(jpe?g|png|webp|gif)$/i, '').toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new Error('Enter an image UUID or a UUID filename.');
  return id;
}
export function imageLinksOffset(params: URLSearchParams): number {
  const text = params.get('offset') ?? '0', offset = Number(text);
  if (!/^(0|[1-9][0-9]*)$/.test(text) || !Number.isSafeInteger(offset) || offset > 1000000) throw new Error('Invalid linked-record page.');
  return offset;
}
export function imageBucket(value: unknown): ImageBucket {
  if (typeof value !== 'string' || !IMAGE_BUCKETS.includes(value as ImageBucket)) throw new Error('Choose a valid image bucket.');
  return value as ImageBucket;
}
export function imageFilters(params: URLSearchParams) {
  const bucket = imageBucket(params.get('bucket') ?? IMAGE_BUCKETS[0]);
  const search = (params.get('q') ?? '').trim();
  const offsetText = params.get('offset') ?? '0', offset = Number(offsetText);
  if (search.length > 200 || !/^(0|[1-9][0-9]*)$/.test(offsetText) || !Number.isSafeInteger(offset) || offset > 1000000) throw new Error('Invalid image search.');
  return { bucket, search, offset };
}
export function libraryImageUrl(image: Pick<LibraryImage, 'id' | 'updatedAt'>) {
  return `/api/images/${encodeURIComponent(image.id)}/file?v=${encodeURIComponent(image.updatedAt)}`;
}
