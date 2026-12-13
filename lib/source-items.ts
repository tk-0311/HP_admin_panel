/** Source ingestion is data only. Images are retained as URLs, never fetched here. */
export type SourceItemInput = {
  source_key: string; kind: 'article' | 'event'; title: string; body: string; url: string;
  image_urls: string[]; published_at: string | null; published_on: string | null;
  starts_at: string | null; ends_at: string | null; location: string;
  event_status: string; source_updated_at: string | null; scraped_at: string;
};
const fields = ['source_key','kind','title','body','url','image_urls','published_at','published_on','starts_at','ends_at','location','event_status','source_updated_at','scraped_at'];
export function sourceObject(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Invalid or unexpected source fields.');
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number, required = false): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\u0000') || (required && !value.trim())) throw new Error('Source text is missing or too long.');
  return value.trim();
}
function timestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error('Source dates must include a timezone.');
  // Reject calendar overflow such as February 30 rather than normalizing it.
  const day = value.slice(0, 10); validDate(day);
  return new Date(value).toISOString();
}
function validDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new Error('Invalid publication date.');
  return value;
}
function safeUrl(value: unknown, source = false): URL {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Invalid source URL.');
  let url: URL; try { url = new URL(value); } catch { throw new Error('Invalid source URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) throw new Error('Use an HTTPS source URL.');
  if (source && !['events.columbia.edu','www.columbiaspectator.com','columbiaspectator.com'].includes(url.hostname)) throw new Error('This source host is not supported.');
  return url;
}
export function sourceItemsPayload(value: unknown): SourceItemInput[] {
  const input = sourceObject(value, ['version','items']);
  if (input.version !== 1 || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > 50) throw new Error('Send between 1 and 50 source items using version 1.');
  const seen = new Set<string>();
  return input.items.map((raw): SourceItemInput => {
    const item = sourceObject(raw, fields);
    if (!['article','event'].includes(String(item.kind))) throw new Error('Unknown source kind.');
    const kind = item.kind as SourceItemInput['kind'];
    const url = safeUrl(item.url, true);
    if ((kind === 'event') !== (url.hostname === 'events.columbia.edu')) throw new Error('Source kind does not match its host.');
    const key = text(item.source_key, 512, true);
    if ((kind === 'article' && key !== `story:${url.href}`) || (kind === 'event' && !/^columbia-event:[^\s]+:[^\s]*$/.test(key)) || seen.has(key)) throw new Error('Invalid or duplicate source identity.');
    seen.add(key);
    if (!Array.isArray(item.image_urls) || item.image_urls.length > 40) throw new Error('Invalid source images.');
    const imageUrls = [...new Set(item.image_urls.map(value => safeUrl(value).href))];
    const publishedAt = timestamp(item.published_at);
    const publishedOn = item.published_on == null ? null : validDate(text(item.published_on, 10, true));
    const startsAt = timestamp(item.starts_at), endsAt = timestamp(item.ends_at), scrapedAt = timestamp(item.scraped_at);
    if (!scrapedAt || (kind === 'article' && !publishedAt && !publishedOn) || (kind === 'event' && !startsAt)) throw new Error('This source is missing its required date.');
    if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) throw new Error('An event cannot end before it starts.');
    if (publishedAt && publishedOn) throw new Error('Use a publication timestamp or date, not both.');
    if (kind === 'article' && (startsAt || endsAt)) throw new Error('Articles cannot have event dates.');
    const eventStatus = text(item.event_status ?? '', 40).toUpperCase();
    if (kind === 'event' && !['CONFIRMED','TENTATIVE','CANCELLED','CANCELED'].includes(eventStatus)) throw new Error('Unknown event status.');
    return { source_key: key, kind, url: url.href, title: text(item.title, 500, true), body: text(item.body, 50000, true), image_urls: imageUrls,
      published_at: publishedAt, published_on: publishedOn, starts_at: startsAt, ends_at: endsAt, location: text(item.location ?? '', 1000), event_status: eventStatus,
      source_updated_at: timestamp(item.source_updated_at), scraped_at: scrapedAt };
  });
}

export function sourceContext(source: Record<string, unknown>): string {
  // JSON encoding keeps source text delineated as untrusted facts, including fake delimiters.
  const facts = { title: source.title, kind: source.kind, url: source.url, published_at: source.published_at, published_on: source.published_on,
    starts_at: source.starts_at, ends_at: source.ends_at, location: source.location, event_status: source.event_status,
    body: String(source.body ?? '').slice(0, 7000) };
  let context = JSON.stringify(facts);
  while (context.length > 10000 && facts.body.length) { facts.body = facts.body.slice(0, Math.max(0, facts.body.length - 1000)); context = JSON.stringify(facts); }
  if (context.length > 10000) throw new Error('Source context is too large.');
  return context;
}
