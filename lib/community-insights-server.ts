import type { SupabaseClient } from '@supabase/supabase-js';
import { captionImageSource } from './caption-image';
import { communityInsightsQuery, InsightsInputError, INSIGHTS_PAGE_SIZE, type CommunityInsights, type CommunityInsightsQuery, type CommunityMeme, type InsightMetrics } from './community-insights';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const missing = new Set(['PGRST202', '42883']);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid insight response');
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 1000): string {
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid insight response');
  return value;
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid insight response');
  return value;
}
function percent(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) throw new Error('Invalid insight response');
  return value;
}
function id(value: unknown): string {
  const result = text(value, 36);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)) throw new Error('Invalid insight response');
  return result;
}
function date(value: unknown): string {
  const result = text(value, 50);
  if (!Number.isFinite(Date.parse(result))) throw new Error('Invalid insight response');
  return result;
}
function rows<T>(value: unknown, parse: (row: unknown) => T, limit = 10000): T[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error('Invalid insight response');
  return value.map(parse);
}
function metrics(value: unknown): InsightMetrics {
  const row = object(value);
  const result = { memes: count(row.memes), likes: count(row.likes), dislikes: count(row.dislikes), votes: count(row.votes), approval: percent(row.approval), comments: count(row.comments) };
  if (result.likes + result.dislikes !== result.votes || (result.votes === 0 ? result.approval !== null : result.approval === null || Math.abs(result.approval - result.likes / result.votes * 100) > .051)) throw new Error('Invalid insight response');
  return result;
}
function meme(value: unknown): CommunityMeme {
  const row = object(value), generationId = id(row.id);
  const m = metrics({ ...row, memes: 1 });
  const path = row.image_path === null ? null : text(row.image_path, 200);
  return { id: generationId, caption: text(row.caption, 5000), style: text(row.style, 30), created_at: date(row.created_at), author_name: text(row.author_name, 500), likes: m.likes, dislikes: m.dislikes, votes: m.votes, approval: m.approval, comments: m.comments, image_url: path ? captionImageSource(generationId, path) : null };
}

/** The protected RPC, rather than capped dashboard lists or caller-owned votes, supplies totals. */
export function parseCommunityInsights(value: unknown, query: CommunityInsightsQuery): CommunityInsights {
  const row = object(value), t = object(row.totals), c = object(row.coverage), p = object(row.people), page = object(row.memes);
  if (row.window !== query.window) throw new Error('Invalid insight response');
  const generated = date(row.generated_at), since = row.window_since === null ? null : date(row.window_since);
  if ((query.window === 'all') !== (since === null)) throw new Error('Invalid insight response');
  const totals = {
    published_memes: count(t.published_memes), likes: count(t.likes), dislikes: count(t.dislikes), votes: count(t.votes), approval: percent(t.approval),
    distinct_voters: count(t.distinct_voters), total_comments: count(t.total_comments), distinct_commenters: count(t.distinct_commenters), publishing_creators: count(t.publishing_creators), max_votes: count(t.max_votes), memes_with_five_votes: count(t.memes_with_five_votes),
  };
  metrics({ memes: totals.published_memes, ...totals, comments: totals.total_comments });
  const coverage = {
    memes_with_votes: count(c.memes_with_votes), memes_without_votes: count(c.memes_without_votes), feedback_percent: percent(c.feedback_percent),
    memes_with_comments: count(c.memes_with_comments), keyword_memes: count(c.keyword_memes), keyword_percent: percent(c.keyword_percent),
    attributed_memes: count(c.attributed_memes), unattributed_memes: count(c.unattributed_memes), attributed_percent: percent(c.attributed_percent),
  };
  if (coverage.memes_with_votes + coverage.memes_without_votes !== totals.published_memes || coverage.attributed_memes + coverage.unattributed_memes !== totals.published_memes || coverage.keyword_memes > totals.published_memes || coverage.memes_with_comments > totals.published_memes) throw new Error('Invalid insight response');
  const people = { voters: count(p.voters), commenters: count(p.commenters), creators: count(p.creators), participants: count(p.participants), voter_commenter_overlap: count(p.voter_commenter_overlap), registered_profiles: count(p.registered_profiles) };
  if (people.voters !== totals.distinct_voters || people.commenters !== totals.distinct_commenters || people.creators !== totals.publishing_creators || people.voter_commenter_overlap > Math.min(people.voters, people.commenters)) throw new Error('Invalid insight response');
  const memes = { items: rows(page.items, meme, INSIGHTS_PAGE_SIZE), total: count(page.total), limit: count(page.limit), offset: count(page.offset), has_more: page.has_more as boolean };
  if (memes.limit !== INSIGHTS_PAGE_SIZE || memes.offset !== query.offset || typeof page.has_more !== 'boolean' || memes.has_more !== (memes.offset + memes.limit < memes.total) || memes.items.length !== Math.min(memes.limit, Math.max(0, memes.total - memes.offset))) throw new Error('Invalid insight response');
  if (new Set(memes.items.map(item => item.id)).size !== memes.items.length) throw new Error('Invalid insight response');
  const featured_memes = rows(row.featured_memes, meme, 3);
  const styles = rows(row.styles, value => { const item = object(value); return { ...metrics(item), style: text(item.style, 30) }; }, 3);
  const topics = rows(row.topics, value => { const item = object(value); if (typeof item.active !== 'boolean') throw new Error('Invalid insight response'); return { ...metrics(item), keyword_id: id(item.keyword_id), name: text(item.name, 200), active: item.active }; });
  const prompts = rows(row.prompts, value => { const item = object(value); if (!['news', 'event', 'general'].includes(String(item.purpose)) || count(item.revision) < 1) throw new Error('Invalid insight response'); return { ...metrics(item), chain_id: id(item.chain_id), chain_name: text(item.chain_name, 500), revision: count(item.revision), purpose: item.purpose as CommunityInsights['prompts'][number]['purpose'] }; });
  return { generated_at: generated, window: query.window, window_since: since, totals, coverage, featured_memes, memes, styles, topics, prompts, people };
}

// Parent route requires the existing Admin JWT; the RPC independently enforces the Admin role.
export async function communityInsightsResponse(request: Request, client: Pick<SupabaseClient, 'rpc'>): Promise<Response> {
  if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
  try {
    const query = communityInsightsQuery(new URL(request.url).searchParams);
    const result = await client.rpc('get_admin_community_insights', { p_window: query.window, p_meme_filter: query.filter, p_min_votes: query.minVotes, p_query: query.query, p_limit: INSIGHTS_PAGE_SIZE, p_offset: query.offset });
    if (result.error) {
      if (missing.has(result.error.code ?? '')) return json({ error: 'Community Insights needs its read-only database reader enabled.', setupRequired: true }, 503);
      if (result.error.code === '42501') return json({ error: 'Admin access required.' }, 403);
      if (result.error.code === '22023') return json({ error: 'Check the insight filters.' }, 400);
      return json({ error: 'Community Insights could not be loaded. Please retry.' }, 502);
    }
    return json(parseCommunityInsights(result.data, query));
  } catch (error) {
    return json({ error: error instanceof InsightsInputError ? error.message : 'Community Insights could not be loaded. Please retry.' }, error instanceof InsightsInputError ? 400 : 502);
  }
}
