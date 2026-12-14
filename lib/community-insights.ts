export type InsightsWindow = 'all' | '7d' | '30d';
export type InsightsPurpose = 'news' | 'event' | 'general';
export type InsightsMemeFilter = 'all' | 'without_votes';

export type InsightMetrics = {
  memes: number; likes: number; dislikes: number; votes: number;
  approval: number | null; comments: number;
};
export type CommunityMeme = {
  id: string; caption: string; style: string; created_at: string; author_name: string;
  likes: number; dislikes: number; votes: number; approval: number | null;
  comments: number; image_url: string | null;
};
export type CommunityInsights = {
  generated_at: string; window: InsightsWindow; window_since: string | null;
  totals: {
    published_memes: number; likes: number; dislikes: number; votes: number;
    approval: number | null; distinct_voters: number; total_comments: number;
    distinct_commenters: number; publishing_creators: number;
    max_votes: number; memes_with_five_votes: number;
  };
  coverage: {
    memes_with_votes: number; memes_without_votes: number; feedback_percent: number | null;
    memes_with_comments: number; keyword_memes: number; keyword_percent: number | null;
    attributed_memes: number; unattributed_memes: number; attributed_percent: number | null;
  };
  featured_memes: CommunityMeme[];
  memes: { items: CommunityMeme[]; total: number; limit: number; offset: number; has_more: boolean };
  styles: (InsightMetrics & { style: string })[];
  topics: (InsightMetrics & { keyword_id: string; name: string; active: boolean })[];
  prompts: (InsightMetrics & { chain_id: string; chain_name: string; revision: number; purpose: InsightsPurpose })[];
  people: {
    voters: number; commenters: number; creators: number; participants: number;
    voter_commenter_overlap: number; registered_profiles: number;
  };
};
export type CommunityInsightsQuery = {
  window: InsightsWindow; filter: InsightsMemeFilter; minVotes: 0 | 5; query: string; offset: number;
};
export const INSIGHTS_PAGE_SIZE = 25;

export class InsightsInputError extends Error {}

export function communityInsightsQuery(params: URLSearchParams): CommunityInsightsQuery {
  const allowed = new Set(['window', 'filter', 'min_votes', 'q', 'offset']);
  for (const key of params.keys()) if (!allowed.has(key) || params.getAll(key).length !== 1) throw new InsightsInputError('Invalid insight filters.');
  const window = params.get('window') ?? 'all', filter = params.get('filter') ?? 'all';
  const min = params.get('min_votes') ?? '0', offsetText = params.get('offset') ?? '0';
  const query = (params.get('q') ?? '').trim(), offset = Number(offsetText);
  if (!['all', '7d', '30d'].includes(window) || !['all', 'without_votes'].includes(filter)
    || !['0', '5'].includes(min) || query.length > 200
    || !/^(0|[1-9][0-9]*)$/.test(offsetText) || !Number.isSafeInteger(offset) || offset > 100000) {
    throw new InsightsInputError('Invalid insight filters.');
  }
  return { window: window as InsightsWindow, filter: filter as InsightsMemeFilter, minVotes: Number(min) as 0 | 5, query, offset };
}
