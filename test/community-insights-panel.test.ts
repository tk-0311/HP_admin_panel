import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'node:test';
import type { CommunityInsights, CommunityMeme } from '../lib/community-insights';
import CommunityInsightsPanel, { CommunityInsightsOverview, CommunityMemeTable, fetchCommunityInsights, insightPercent } from '../app/admin/CommunityInsightsPanel';

const meme: CommunityMeme = { id: '11111111-1111-4111-8111-111111111111', caption: 'A current caption', style: 'dry', created_at: '2026-12-13T10:00:00Z', author_name: 'Member', likes: 1, dislikes: 1, votes: 2, approval: 50, comments: 1, image_url: '/api/caption-images/11111111-1111-4111-8111-111111111111' };
const snapshot: CommunityInsights = {
  generated_at: '2026-12-13T15:00:00Z', window: 'all', window_since: null,
  totals: { published_memes: 4, likes: 2, dislikes: 1, votes: 3, approval: 66.7, distinct_voters: 2, total_comments: 1, distinct_commenters: 1, publishing_creators: 2, max_votes: 2, memes_with_five_votes: 0 },
  coverage: { memes_with_votes: 2, memes_without_votes: 2, feedback_percent: 50, memes_with_comments: 1, keyword_memes: 1, keyword_percent: 25, attributed_memes: 2, unattributed_memes: 2, attributed_percent: 50 },
  featured_memes: [meme], memes: { items: [meme], total: 4, limit: 25, offset: 0, has_more: false },
  styles: [{ style: 'dry', memes: 2, likes: 1, dislikes: 1, votes: 2, approval: 50, comments: 1 }],
  topics: [{ keyword_id: '22222222-2222-4222-8222-222222222222', name: 'Campus', active: true, memes: 1, likes: 1, dislikes: 0, votes: 1, approval: 100, comments: 0 }],
  prompts: [{ chain_id: '33333333-3333-4333-8333-333333333333', chain_name: 'News concept chain', revision: 2, purpose: 'news', memes: 2, likes: 1, dislikes: 1, votes: 2, approval: 50, comments: 1 }],
  people: { voters: 2, commenters: 1, creators: 2, participants: 3, voter_commenter_overlap: 1, registered_profiles: 4 },
};

test('overview uses the supplied all-data metrics and retains sample sizes without mock statistics', () => {
  const markup = renderToStaticMarkup(createElement(CommunityInsightsOverview, { data: snapshot, onOpen() {}, onSection() {}, onPurpose() {} }));
  assert.match(markup, />3<\/strong>/);
  assert.match(markup, /2 likes/); assert.match(markup, /1 dislikes/);
  assert.match(markup, /66\.7%/); assert.match(markup, /Accounts that left a current vote/);
  assert.match(markup, /Across 1 meme/); assert.match(markup, /50% of published memes have votes/);
  assert.match(markup, /no meme has more than 2 votes/);
  assert.match(markup, /2 of 4 memes have saved prompt attribution/);
  assert.doesNotMatch(markup, /Sample detail|Example breakdown|77\.8|★★★★★|33 memes are waiting/);
});

test('zero-feedback approval is unavailable rather than a measured zero percent', () => {
  const empty: CommunityInsights = { ...snapshot, totals: { published_memes: 0, votes: 0, likes: 0, dislikes: 0, approval: null, max_votes: 0, distinct_voters: 0, total_comments: 0, distinct_commenters: 0, publishing_creators: 0, memes_with_five_votes: 0 }, coverage: { memes_with_votes: 0, memes_without_votes: 0, feedback_percent: null, memes_with_comments: 0, keyword_memes: 0, keyword_percent: null, attributed_memes: 0, unattributed_memes: 0, attributed_percent: null }, featured_memes: [], memes: { items: [], total: 0, limit: 25, offset: 0, has_more: false }, styles: [], topics: [], prompts: [], people: { ...snapshot.people, voters: 0, commenters: 0, creators: 0, participants: 0, voter_commenter_overlap: 0 } };
  const markup = renderToStaticMarkup(createElement(CommunityInsightsOverview, { data: empty, onOpen() {}, onSection() {}, onPurpose() {} }));
  assert.equal(insightPercent(null), '—'); assert.equal(insightPercent(0), '0%');
  assert.match(markup, />—<\/strong>/);
  assert.match(markup, /No published memes in this window/);
  assert.doesNotMatch(markup, />0%<|>0\.0%<|★★★★★/);
});

test('meme rows escape caption content, show the real ID and keep comments separate from votes', () => {
  const markup = renderToStaticMarkup(createElement(CommunityMemeTable, { memes: [{ ...meme, caption: '<script>caption</script>', votes: 0, likes: 0, dislikes: 0, approval: null, comments: 7 }], onOpen() {} }));
  assert.match(markup, /&lt;script&gt;caption&lt;\/script&gt;/); assert.doesNotMatch(markup, /<script>/);
  assert.match(markup, /11111111-1111-4111-8111-111111111111/);
  assert.match(markup, /<th scope="col">Comments<\/th>/); assert.match(markup, /<td>7<\/td>/);
  assert.match(markup, /<td>—<\/td>/); assert.match(markup, /Open meme:/);
});

test('initial page exposes five valid keyboard tab targets with no removed subtitle or banner', () => {
  const markup = renderToStaticMarkup(createElement(CommunityInsightsPanel));
  const controls = [...markup.matchAll(/aria-controls="([^"]+)"/g)].map(match => match[1]);
  assert.equal(controls.length, 5);
  for (const control of controls) assert.ok(markup.includes(`id="${control}"`));
  assert.deepEqual([...markup.matchAll(/role="tab"[^>]*>([^<]+)<\/button>/g)].map(match => match[1]), ['Overview', 'Memes', 'Styles &amp; topics', 'Prompts', 'People']);
  assert.match(markup, /Community <em>Insights<\/em>/);
  assert.doesNotMatch(markup, /Sources &amp; prompts|Understand what makes|waiting for feedback|Design preview|Sample detail/);
  assert.equal((markup.match(/aria-selected="true"/g) ?? []).length, 1);
  assert.equal((markup.match(/role="tab"[^>]*tabindex="0"/g) ?? []).length, 1);
});

test('read-only loader preserves setup failures and never converts them into empty snapshots', async () => {
  const seen: RequestInit[] = [];
  const transport = (async (_input: unknown, init?: RequestInit) => { seen.push(init!); return Response.json({ error: 'Insights database setup is required.', setupRequired: true }, { status: 503 }); }) as typeof fetch;
  const signal = new AbortController().signal;
  await assert.rejects(fetchCommunityInsights('/api/community-insights?window=all', signal, transport), (error: unknown) => {
    assert.equal((error as Error).message, 'Insights database setup is required.');
    assert.equal((error as { setupRequired: boolean }).setupRequired, true);
    return true;
  });
  assert.equal(seen[0].credentials, 'same-origin'); assert.equal(seen[0].cache, 'no-store'); assert.equal(seen[0].signal, signal);
  assert.equal(seen[0].method, undefined, 'loader uses a GET request');
});

test('read-only loader returns actual snapshot data and distinguishes permission and malformed-response errors', async () => {
  const signal = new AbortController().signal;
  const success = (async () => Response.json(snapshot)) as typeof fetch;
  assert.deepEqual(await fetchCommunityInsights('/api/community-insights', signal, success), snapshot);
  await assert.rejects(fetchCommunityInsights('/api/community-insights', signal, (async () => Response.json({ error: 'Admin access required.' }, { status: 403 })) as typeof fetch), /Admin access required/);
  await assert.rejects(fetchCommunityInsights('/api/community-insights', signal, (async () => new Response('broken response', { status: 502 })) as typeof fetch), /unreadable response/);
});
