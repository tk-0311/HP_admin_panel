'use client';

import { useEffect } from 'react';
import { startSourceDraftBrowserRunner, SOURCE_DRAFT_SETTINGS_CHANGED, SOURCE_DRAFTS_UPDATED, SOURCE_DRAFT_RUNNER_STATE } from '../../lib/source-draft-browser-runner';

const cooldownKey = 'humor-project-source-drafts-next-run-at';
let fallbackNextRunAt = 0;
function readNextRunAt() {
  try {
    const stored = Number(window.localStorage.getItem(cooldownKey));
    if (Number.isSafeInteger(stored) && stored > 0) fallbackNextRunAt = Math.max(fallbackNextRunAt, stored);
  } catch { /* Retain the current tab's pause if storage is unavailable. */ }
  return fallbackNextRunAt;
}
function writeNextRunAt(deadline: number) {
  fallbackNextRunAt = deadline;
  try { window.localStorage.setItem(cooldownKey, String(deadline)); } catch { /* In-memory pacing still applies. */ }
}

// Every Admin route renders Dashboard, so drafting can continue while an Admin
// works elsewhere. The current session and its tokens stay in the server bridge.
export default function SourceDraftAutoRunner({ csrf }: { csrf: string }) {
  useEffect(() => {
    if (!csrf) return;
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('humor-project-source-drafts');
    const updated = () => window.dispatchEvent(new Event(SOURCE_DRAFTS_UPDATED));
    const saved = () => { updated(); channel?.postMessage({ type: 'drafts-updated' }); };
    if (channel) channel.onmessage = event => {
      if (event.data?.type === 'drafts-updated') updated();
    };
    const runner = startSourceDraftBrowserRunner({ csrf, readNextRunAt, writeNextRunAt,
      ...(navigator.locks ? { withLock: async (work: () => Promise<void>) => {
        await navigator.locks.request('humor-project-source-drafts', { mode: 'exclusive', ifAvailable: true }, async lock => {
          if (lock) await work();
        });
      } } : {}),
      onDraft: saved, onIdle: updated, onError: updated,
      onState: state => window.dispatchEvent(new CustomEvent(SOURCE_DRAFT_RUNNER_STATE, { detail: state })),
    });
    const wake = () => runner.wake();
    window.addEventListener(SOURCE_DRAFT_SETTINGS_CHANGED, wake);
    return () => { window.removeEventListener(SOURCE_DRAFT_SETTINGS_CHANGED, wake); runner.stop(); channel?.close(); };
  }, [csrf]);
  return null;
}
