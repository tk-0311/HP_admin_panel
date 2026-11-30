export const KEYWORD_NAME_LIMIT = 32;
export const KEYWORD_DESCRIPTION_LIMIT = 220;
export const KEYWORD_CATALOG_LIMIT = 500;
export const MEME_KEYWORD_LIMIT = 4;
export const KEYWORD_MEME_PAGE_SIZE = 12;

export type Keyword = {
  id: string;
  name: string;
  description: string;
  active: boolean;
  sort_order: number;
  revision: number;
  usage_count: number;
  updated_at: string;
};
export type KeywordTag = Pick<Keyword, 'id' | 'name' | 'active'>;
export type KeywordMeme = {
  id: string;
  caption: string;
  style: string;
  image_url: string | null;
  keywords: KeywordTag[];
};
export type KeywordListResult = { keywords: Keyword[]; total: number; setupRequired?: boolean; message?: string };
export type KeywordMemePage = {
  memes: KeywordMeme[];
  total: number;
  offset: number;
  limit: number;
  setupRequired?: boolean;
  message?: string;
};

export class KeywordInputError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function keywordId(value: unknown): string {
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw new KeywordInputError('Choose a valid keyword or meme.');
  return value.toLowerCase();
}

function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
    throw new KeywordInputError('Invalid keyword fields.');
  }
  return value as Record<string, unknown>;
}

export function keywordRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 2147483647) {
    throw new KeywordInputError('Reload this keyword before saving or deleting it.');
  }
  return value;
}

function idList(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.length > max) throw new KeywordInputError(`Choose at most ${max} keywords.`);
  const ids = value.map(keywordId);
  if (new Set(ids).size !== ids.length) throw new KeywordInputError('Choose each keyword only once.');
  return ids;
}

export function keywordPayload(value: unknown, editing = false) {
  const data = object(value, ['name', 'description', 'active', ...(editing ? ['revision'] : [])]);
  if (typeof data.name !== 'string' || typeof data.description !== 'string' || typeof data.active !== 'boolean') {
    throw new KeywordInputError('Enter a keyword name, definition, and active status.');
  }
  const name = data.name.trim().replace(/\s+/gu, ' '), description = data.description.trim();
  if (!name || Array.from(name).length > KEYWORD_NAME_LIMIT || !description || Array.from(description).length > KEYWORD_DESCRIPTION_LIMIT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(name + description)) {
    throw new KeywordInputError(`Keep the name within ${KEYWORD_NAME_LIMIT} characters and its definition within ${KEYWORD_DESCRIPTION_LIMIT} characters.`);
  }
  return { name, description, active: data.active, revision: editing ? keywordRevision(data.revision) : null };
}

export function keywordDeletePayload(value: unknown) {
  const data = object(value, ['revision']);
  return { revision: keywordRevision(data.revision) };
}

export function keywordReorderPayload(value: unknown) {
  const data = object(value, ['ids', 'expected_ids']);
  const ids = idList(data.ids, KEYWORD_CATALOG_LIMIT), expected_ids = idList(data.expected_ids, KEYWORD_CATALOG_LIMIT);
  const expected = new Set(expected_ids);
  if (ids.length !== expected_ids.length || ids.some(id => !expected.has(id))) {
    throw new KeywordInputError('Reload the keyword list before changing its order.');
  }
  return { ids, expected_ids };
}

export function memeKeywordPayload(value: unknown) {
  const data = object(value, ['keyword_ids', 'expected_keyword_ids']);
  return { keyword_ids: idList(data.keyword_ids, MEME_KEYWORD_LIMIT), expected_keyword_ids: idList(data.expected_keyword_ids, 100) };
}

export function keywordMemeQuery(params: URLSearchParams, allowKeywordId = true): { keywordId: string | null; offset: number } {
  const allowed = allowKeywordId ? ['keywordId', 'offset'] : ['offset'];
  for (const key of params.keys()) if (!allowed.includes(key) || params.getAll(key).length !== 1) throw new KeywordInputError('Invalid meme keyword filters.');
  const raw = params.get('offset') ?? '0', offset = Number(raw);
  if (!/^(0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(offset) || offset > 1000000) throw new KeywordInputError('Choose a valid meme page.');
  return { keywordId: params.has('keywordId') ? keywordId(params.get('keywordId')) : null, offset };
}
