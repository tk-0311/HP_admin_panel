export const PROMPT_STUDIO_URL = 'https://prompt-chain-chi.vercel.app/';
export const RESPONSE_HISTORY_PATH = '/admin/prompts/responses';
export const SIGNUP_DOMAINS_PATH = '/admin/signup-domains';
export const WHITELISTED_EMAILS_PATH = '/admin/whitelisted-emails';
export const IMAGES_PATH = '/admin/images';
export const KEYWORDS_PATH = '/admin/keywords';
export const SOURCES_PATH = '/admin/sources';
export const COMMENTS_PATH = '/admin/comments';
export const REPORTS_PATH = '/admin/reports';
export const COMMUNITY_INSIGHTS_PATH = '/admin/community-insights';
export const ADMIN_VIEW_LABELS = {
  overview: 'Overview', media: 'Generations', comments: 'Comments', reports: 'Reports', images: 'Images', keywords: 'Keywords', sources: 'News & Events',
  'prompt-responses': 'Chain responses', models: 'Models', people: 'People',
  signals: 'Community Insights', operations: 'Operations', 'signup-domains': 'Signup domains', 'whitelisted-emails': 'Whitelisted emails',
} as const;
export type AdminView = keyof typeof ADMIN_VIEW_LABELS;

export function adminView(pathname: string, hash: string): AdminView {
  if (pathname === COMMUNITY_INSIGHTS_PATH || pathname === `${COMMUNITY_INSIGHTS_PATH}/`) return 'signals';
  if (pathname === COMMENTS_PATH || pathname === `${COMMENTS_PATH}/`) return 'comments';
  if (pathname === REPORTS_PATH || pathname === `${REPORTS_PATH}/`) return 'reports';
  if (pathname === SOURCES_PATH || pathname === `${SOURCES_PATH}/`) return 'sources';
  if (pathname === IMAGES_PATH || pathname === `${IMAGES_PATH}/`) return 'images';
  if (pathname === KEYWORDS_PATH || pathname === `${KEYWORDS_PATH}/`) return 'keywords';
  if (pathname === RESPONSE_HISTORY_PATH || pathname === `${RESPONSE_HISTORY_PATH}/`) return 'prompt-responses';
  if (pathname === SIGNUP_DOMAINS_PATH || pathname === `${SIGNUP_DOMAINS_PATH}/`) return 'signup-domains';
  if (pathname === WHITELISTED_EMAILS_PATH || pathname === `${WHITELISTED_EMAILS_PATH}/`) return 'whitelisted-emails';
  const view = hash.slice(1);
  return Object.hasOwn(ADMIN_VIEW_LABELS, view) ? view as AdminView : 'overview';
}

// An explicit allowlist keeps sign-in return URLs inside the admin application.
export function adminDestination(value: unknown): string {
  if (value === COMMUNITY_INSIGHTS_PATH || value === `${COMMUNITY_INSIGHTS_PATH}/` || value === '/admin#signals') return COMMUNITY_INSIGHTS_PATH;
  if (typeof value === 'string') {
    const match = value.match(/^\/admin\/(comments|reports)(?:\/?|\?generation_id=([0-9a-f-]{36}))$/i);
    if (match) {
      const path = match[1].toLowerCase() === 'comments' ? COMMENTS_PATH : REPORTS_PATH;
      if (!match[2]) return path;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(match[2])) return `${path}?generation_id=${match[2].toLowerCase()}`;
    }
  }
  if (value === '/admin#comments') return COMMENTS_PATH;
  if (value === '/admin#reports') return REPORTS_PATH;
  if (value === SOURCES_PATH || value === `${SOURCES_PATH}/` || value === '/admin#sources') return SOURCES_PATH;
  if (value === '/admin#prompts') return value;
  if (value === IMAGES_PATH || value === `${IMAGES_PATH}/` || value === '/admin#images') return IMAGES_PATH;
  if (value === KEYWORDS_PATH || value === `${KEYWORDS_PATH}/` || value === '/admin#keywords') return KEYWORDS_PATH;
  if (value === RESPONSE_HISTORY_PATH || value === `${RESPONSE_HISTORY_PATH}/` || value === '/admin#prompt-responses') return RESPONSE_HISTORY_PATH;
  if (value === SIGNUP_DOMAINS_PATH || value === `${SIGNUP_DOMAINS_PATH}/` || value === '/admin#signup-domains') return SIGNUP_DOMAINS_PATH;
  if (value === WHITELISTED_EMAILS_PATH || value === `${WHITELISTED_EMAILS_PATH}/` || value === '/admin#whitelisted-emails') return WHITELISTED_EMAILS_PATH;
  if (typeof value === 'string' && value.startsWith('/admin#') && Object.hasOwn(ADMIN_VIEW_LABELS, value.slice(7))) return value;
  return '/admin';
}

export function adminLoginPath(destination: unknown, error?: string): string {
  const next = adminDestination(destination);
  const query = new URLSearchParams();
  if (error) query.set('error', error);
  if (next !== '/admin') query.set('next', next);
  return `/login${query.size ? `?${query}` : ''}`;
}

export function adminSignInPath(destination: unknown): string {
  const next = adminDestination(destination);
  return next === '/admin' ? '/auth/google' : `/auth/google?${new URLSearchParams({ next })}`;
}
