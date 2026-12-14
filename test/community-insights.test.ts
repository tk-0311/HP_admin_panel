import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { communityInsightsQuery } from '../lib/community-insights';
import { communityInsightsResponse, parseCommunityInsights } from '../lib/community-insights-server';

const first = '11111111-1111-4111-8111-111111111111', second = '22222222-2222-4222-8222-222222222222';
const at = '2026-12-13T12:00:00Z';
const query = () => communityInsightsQuery(new URLSearchParams());
function snapshot() {
  const metrics = { memes: 1, likes: 1, dislikes: 1, votes: 2, approval: 50, comments: 1 };
  const item = { id: first, caption: 'A real saved caption', style: 'dry', created_at: at, author_name: 'Member', likes: 1, dislikes: 1, votes: 2, approval: 50, comments: 1, image_path: 'owner/image.png' };
  const unrated = { ...item, id: second, likes: 0, dislikes: 0, votes: 0, approval: null, comments: 0, image_path: null };
  return {
    generated_at: at, window: 'all', window_since: null as string | null,
    totals: { published_memes: 2, likes: 1, dislikes: 1, votes: 2, approval: 50, distinct_voters: 2, total_comments: 1, distinct_commenters: 1, publishing_creators: 2, max_votes: 2, memes_with_five_votes: 0 },
    coverage: { memes_with_votes: 1, memes_without_votes: 1, feedback_percent: 50, memes_with_comments: 1, keyword_memes: 1, keyword_percent: 50, attributed_memes: 1, unattributed_memes: 1, attributed_percent: 50 },
    featured_memes: [item, unrated], memes: { items: [item, unrated], total: 2, limit: 25, offset: 0, has_more: false },
    styles: [{ ...metrics, style: 'dry' }], topics: [{ ...metrics, keyword_id: second, name: 'Campus life', active: false }],
    prompts: [{ ...metrics, chain_id: second, chain_name: 'Saved publication name', revision: 2, purpose: 'general' }],
    people: { voters: 2, commenters: 1, creators: 2, participants: 2, voter_commenter_overlap: 1, registered_profiles: 3 },
  };
}
function fixture(data: unknown, error?: { code: string; message?: string }) {
  const calls: { name: string; args: unknown }[] = [];
  const client = createClient('https://project.supabase.co', 'test-key', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/rest/v1/rpc/get_admin_community_insights');
    calls.push({ name: url.pathname.split('/').at(-1)!, args: JSON.parse(String(init?.body ?? '{}')) });
    return Response.json(error ?? data, { status: error ? 400 : 200 });
  } } });
  return { client, calls };
}
const request = (search = '') => new Request(`https://admin.example/api/community-insights${search}`);

test('insights use one complete protected snapshot instead of partial or caller-owned table reads', async () => {
  const f = fixture(snapshot()), response = await communityInsightsResponse(request(), f.client), data = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(f.calls, [{ name: 'get_admin_community_insights', args: { p_window: 'all', p_meme_filter: 'all', p_min_votes: 0, p_query: '', p_limit: 25, p_offset: 0 } }]);
  assert.equal(data.totals.votes, 2); assert.equal(data.totals.approval, 50);
  assert.equal(data.memes.items[0].image_url, `/api/caption-images/${first}`);
  assert.equal(data.memes.items[0].image_path, undefined);
  assert.equal(data.memes.items[1].approval, null);
  assert.equal(data.prompts[0].chain_name, 'Saved publication name'); assert.equal(data.prompts[0].revision, 2);
  assert.equal(data.topics[0].active, false);
  assert.match(response.headers.get('cache-control') ?? '', /private, no-store/);
});
test('publication cohorts and paged meme filters retain independent server-side totals', async () => {
  const data = snapshot(); data.window = '7d'; data.window_since = '2026-12-06T12:00:00Z';
  data.memes = { items: [], total: 1, limit: 25, offset: 25, has_more: false };
  const f = fixture(data), response = await communityInsightsResponse(request('?window=7d&filter=without_votes&q=campus&offset=25'), f.client);
  assert.equal(response.status, 200); assert.equal((await response.json()).totals.published_memes, 2);
  assert.deepEqual(f.calls[0].args, { p_window: '7d', p_meme_filter: 'without_votes', p_min_votes: 0, p_query: 'campus', p_limit: 25, p_offset: 25 });
});
test('unknown, duplicate and unbounded insight filters fail before any RPC', async () => {
  for (const search of ['?window=today', '?filter=unrated', '?min_votes=1', '?offset=-1', '?offset=100001', '?offset=1e3', '?window=all&window=7d', '?q=' + 'a'.repeat(201), '?user_id=' + first]) {
    const f = fixture(snapshot()); assert.equal((await communityInsightsResponse(request(search), f.client)).status, 400, search); assert.equal(f.calls.length, 0);
  }
  const f = fixture(snapshot()); assert.equal((await communityInsightsResponse(new Request(request().url, { method: 'POST' }), f.client)).status, 405); assert.equal(f.calls.length, 0);
});
test('missing setup and permission failures never masquerade as zero community feedback', async () => {
  for (const [code, status] of [['PGRST202', 503], ['42883', 503], ['42501', 403], ['XX000', 502]] as const) {
    const f = fixture(null, { code, message: 'Private database details' }), response = await communityInsightsResponse(request(), f.client), data = await response.json();
    assert.equal(response.status, status); assert.equal(data.totals, undefined); assert.doesNotMatch(JSON.stringify(data), /Private database/);
    if (status === 503) assert.equal(data.setupRequired, true);
  }
});
test('inconsistent feedback counts, truncated pages and malformed attribution fail closed', () => {
  for (const mutate of [
    (data: ReturnType<typeof snapshot>) => { data.totals.votes = 3; },
    (data: ReturnType<typeof snapshot>) => { data.coverage.memes_without_votes = 4; },
    (data: ReturnType<typeof snapshot>) => { data.memes.items.pop(); },
    (data: ReturnType<typeof snapshot>) => { data.prompts[0].revision = 0; },
    (data: ReturnType<typeof snapshot>) => { data.featured_memes[1].approval = 0; },
  ]) { const data = snapshot(); mutate(data); assert.throws(() => parseCommunityInsights(data, query())); }
});
test('an empty community has no approval or coverage percentage and no fabricated rows', () => {
  const data = snapshot();
  for (const key of Object.keys(data.totals)) (data.totals as Record<string, number | null>)[key] = key === 'approval' ? null : 0;
  for (const key of Object.keys(data.coverage)) (data.coverage as Record<string, number | null>)[key] = key.endsWith('_percent') ? null : 0;
  for (const key of Object.keys(data.people)) (data.people as Record<string, number>)[key] = 0;
  data.memes = { items: [], total: 0, limit: 25, offset: 0, has_more: false };
  data.featured_memes = []; data.styles = []; data.topics = []; data.prompts = [];
  const result = parseCommunityInsights(data, query());
  assert.equal(result.totals.approval, null); assert.equal(result.coverage.feedback_percent, null); assert.deepEqual(result.memes.items, []);
});
