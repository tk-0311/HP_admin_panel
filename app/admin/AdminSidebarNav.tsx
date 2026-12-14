'use client';

import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import {
  COMMENTS_PATH, REPORTS_PATH, COMMUNITY_INSIGHTS_PATH, IMAGES_PATH, KEYWORDS_PATH, PROMPT_STUDIO_URL, RESPONSE_HISTORY_PATH, SIGNUP_DOMAINS_PATH,
  SOURCES_PATH, WHITELISTED_EMAILS_PATH, type AdminView,
} from '../../lib/admin-navigation';

type IconName = 'overview' | 'generations' | 'comments' | 'reports' | 'images' | 'sources' | 'keywords' | 'studio'
  | 'responses' | 'models' | 'people' | 'domains' | 'whitelist' | 'signals' | 'operations';
type NavigationItem = { label: string; href: string; icon: IconName; view?: AdminView; external?: boolean; count?: boolean };
type Props = {
  currentView: AdminView | '';
  mediaCount: number;
  onPromptStudioClick: (event: MouseEvent<HTMLAnchorElement>) => void;
};

const overview: NavigationItem = { label: 'Overview', href: '/admin#overview', icon: 'overview', view: 'overview' };
const groups: { label: string; items: NavigationItem[] }[] = [
  { label: 'Content', items: [
    { label: 'Generations', href: '/admin#media', icon: 'generations', view: 'media', count: true },
    { label: 'Comments', href: COMMENTS_PATH, icon: 'comments', view: 'comments' },
    { label: 'Reports', href: REPORTS_PATH, icon: 'reports', view: 'reports' },
    { label: 'Images', href: IMAGES_PATH, icon: 'images', view: 'images' },
    { label: 'News & Events', href: SOURCES_PATH, icon: 'sources', view: 'sources' },
    { label: 'Keywords', href: KEYWORDS_PATH, icon: 'keywords', view: 'keywords' },
  ] },
  { label: 'AI tools', items: [
    { label: 'Prompt Studio', href: PROMPT_STUDIO_URL, icon: 'studio', external: true },
    { label: 'Chain responses', href: RESPONSE_HISTORY_PATH, icon: 'responses', view: 'prompt-responses' },
    { label: 'Models', href: '/admin#models', icon: 'models', view: 'models' },
  ] },
  { label: 'People', items: [
    { label: 'All people', href: '/admin#people', icon: 'people', view: 'people' },
    { label: 'Signup domains', href: SIGNUP_DOMAINS_PATH, icon: 'domains', view: 'signup-domains' },
    { label: 'Whitelisted emails', href: WHITELISTED_EMAILS_PATH, icon: 'whitelist', view: 'whitelisted-emails' },
  ] },
  { label: 'Insights', items: [
    { label: 'Community Insights', href: COMMUNITY_INSIGHTS_PATH, icon: 'signals', view: 'signals' },
    { label: 'Operations', href: '/admin#operations', icon: 'operations', view: 'operations' },
  ] },
];

function NavigationIcon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    overview: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
    generations: <><rect x="5" y="3" width="16" height="16" rx="2" /><path d="M17 21H5a2 2 0 0 1-2-2V7M9 8h8M9 12h6" /></>,
    comments: <><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" /><path d="M7 9h10M7 13h7" /></>,
    reports: <><path d="M5 21V4m0 0c5-4 9 4 15 0v11c-6 4-10-4-15 0" /></>,
    images: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8" cy="9" r="1.5" /><path d="m21 15-5-5L6 20" /></>,
    sources: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 8h10M7 12h10M7 16h6" /></>,
    keywords: <><path d="m10 3-2 18M16 3l-2 18M4 9h17M3 15h17" /></>,
    studio: <><path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z" /></>,
    responses: <><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" /><path d="M7 9h10M7 13h7" /></>,
    models: <><path d="m12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5M12 12v10" /></>,
    people: <><circle cx="9" cy="7" r="3" /><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M17 13a5 5 0 0 1 4 5v3" /></>,
    domains: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18Z" /></>,
    whitelist: <><path d="M12 3 4 6v6c0 4 3 7 8 9 5-2 8-5 8-9V6l-8-3Z" /><path d="m8 12 3 3 5-6" /></>,
    signals: <><path d="M3 12h4l3-8 4 16 3-8h4" /></>,
    operations: <><path d="M4 7h16M4 17h16" /><circle cx="9" cy="7" r="3" /><circle cx="15" cy="17" r="3" /></>,
  };
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}

function NavigationLink({ item, currentView, mediaCount, onPromptStudioClick }: Props & { item: NavigationItem }) {
  const active = item.view !== undefined && item.view === currentView;
  return <a className={`nav-item${active ? ' active' : ''}`} href={item.href}
    aria-current={active ? 'page' : undefined} aria-label={item.external ? 'Open Prompt Studio in a new tab' : item.label} title={item.label}
    target={item.external ? '_blank' : undefined} rel={item.external ? 'noopener noreferrer' : undefined}
    aria-haspopup={item.external ? 'dialog' : undefined} aria-controls={item.external ? 'prompt-studio-notice' : undefined}
    onClick={item.external ? onPromptStudioClick : undefined}>
    <span className="nav-icon"><NavigationIcon name={item.icon} /></span>
    <span className="nav-label">{item.label}</span>
    {item.count && <span className="nav-count" id="media-nav-count">{mediaCount}</span>}
    {item.external && <svg className="nav-external-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M7 17 17 7M7 7h10v10" /></svg>}
  </a>;
}

function NavigationGroup({ label, items, ...props }: Props & { label: string; items: NavigationItem[] }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const active = items.some(item => item.view !== undefined && item.view === props.currentView);
  // Reveal route changes without reopening groups after ordinary data refreshes.
  useEffect(() => {
    if (active && ref.current) ref.current.open = true;
  }, [active, props.currentView]);
  return <details ref={ref} className="nav-group" open data-active-group={active}>
    <summary className="nav-group-toggle" aria-label={label}>
      <span className="nav-group-label">{label}</span>
      <svg className="nav-group-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="m9 5 7 7-7 7" /></svg>
    </summary>
    <div className="nav-group-links">{items.map(item => <NavigationLink key={item.href} item={item} {...props} />)}</div>
  </details>;
}

export default function AdminSidebarNav(props: Props) {
  return <nav className="main-nav" aria-label="Main navigation">
    <NavigationLink item={overview} {...props} />
    {groups.map(group => <NavigationGroup key={group.label} {...group} {...props} />)}
  </nav>;
}
