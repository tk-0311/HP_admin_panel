export const SOURCE_DRAFT_POLL_MS = 5 * 60 * 1000;
export const SOURCE_DRAFT_GENERATION_DELAY_MS = 2 * 60 * 1000;
export const SOURCE_DRAFTS_UPDATED = 'source-drafts-updated';
export const SOURCE_DRAFT_SETTINGS_CHANGED = 'source-draft-settings-changed';
export const SOURCE_DRAFT_RUNNER_STATE = 'source-draft-runner-state';

export type SourceDraftBrowserState = {
  status: 'running' | 'waiting' | 'error' | 'signed_out'; message?: string;
};
type Options = {
  csrf: string;
  request?: typeof fetch;
  withLock?: (work: () => Promise<void>) => Promise<void>;
  onDraft?: (draftId: string) => void;
  onIdle?: () => void;
  onState?: (state: SourceDraftBrowserState) => void;
  onError?: () => void;
  now?: () => number;
  readNextRunAt?: () => number;
  writeNextRunAt?: (deadline: number) => void;
  setTimer?: (callback: () => void, delay: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  maxRequests?: number;
  runBudgetMs?: number;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class RunnerError extends Error {
  constructor(message: string, public signedOut = false) { super(message); }
}

// Uses only the current browser's cookie/CSRF session. Server-side claims choose
// saved settings and enforce source/hash leases before any AI request.
export function startSourceDraftBrowserRunner(options: Options) {
  const request = options.request ?? fetch, now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((callback, delay) => setTimeout(callback, delay));
  const clearTimer = options.clearTimer ?? (timer => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const maxRequests = options.maxRequests ?? 1000, runBudgetMs = options.runBudgetMs ?? 50 * 60 * 1000;
  let stopped = false, signedOut = false, active = false, wakeRequested = false;
  let nextRunAt = 0;
  let timer: unknown = null;
  let resumePause: (() => void) | null = null;
  const notify = <T>(callback: ((value: T) => void) | undefined, value: T) => {
    try { callback?.(value); } catch { /* UI observers must not replay paid work. */ }
  };
  const signalState = (state: SourceDraftBrowserState) => { if (!stopped) notify(options.onState, state); };
  function cancelTimer() { if (timer !== null) { clearTimer(timer); timer = null; } }
  function schedule(delay: number) {
    if (stopped || signedOut) return;
    cancelTimer(); timer = setTimer(() => { timer = null; wake(); }, delay);
  }
  function cooldownRemaining() {
    try {
      const shared = options.readNextRunAt?.();
      if (typeof shared === 'number' && Number.isSafeInteger(shared) && shared > 0) nextRunAt = Math.max(nextRunAt, shared);
    } catch { /* Keep the in-memory pause when browser storage is unavailable. */ }
    return Math.max(0, nextRunAt - now());
  }
  function recordCooldown() {
    nextRunAt = now() + SOURCE_DRAFT_GENERATION_DELAY_MS;
    notify(options.writeNextRunAt, nextRunAt);
  }
  async function waitForCooldown() {
    let remaining = cooldownRemaining();
    while (!stopped && remaining > 0) {
      signalState({ status: 'waiting', message: 'Waiting two minutes before the next automatic draft.' });
      await new Promise<void>(resolve => {
        resumePause = resolve;
        timer = setTimer(() => { timer = null; resumePause = null; resolve(); }, remaining);
      });
      remaining = cooldownRemaining();
    }
  }
  async function next() {
    let response: Response;
    try {
      response = await request('/api/source-drafts/run', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': options.csrf }, body: '{}',
        signal: AbortSignal.timeout(305000),
      });
    } catch { throw new RunnerError('Automatic draft generation was interrupted. The queue will be checked again later.'); }
    if (response.status === 401 || response.status === 403) throw new RunnerError('Sign in to Admin again to continue automatic drafts.', true);
    let result: unknown;
    try {
      const raw = await response.text(); if (raw.length > 16000) throw new Error(); result = JSON.parse(raw);
    } catch { throw new RunnerError('The draft save could not be verified. The queue will be checked again later.'); }
    if (!response.ok) throw new RunnerError('A source draft could not be prepared. Check its status in News & Events; the queue will be checked again later.');
    const body = result as { version?: unknown; status?: unknown; draft_id?: unknown } | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.version !== 1
      || (body.status !== 'idle' && (body.status !== 'draft_ready' || typeof body.draft_id !== 'string' || !uuid.test(body.draft_id)))) {
      throw new RunnerError('The draft save could not be verified. The queue will be checked again later.');
    }
    return body.status === 'idle' ? null : body.draft_id as string;
  }
  async function run() {
    active = true;
    let idle = false, failed = false;
    const drain = async () => {
      const deadline = now() + runBudgetMs;
      for (let count = 0; !stopped && count < maxRequests && now() < deadline; count++) {
        await waitForCooldown();
        if (stopped || now() >= deadline) return;
        signalState({ status: 'running' });
        let draft: string | null;
        try { draft = await next(); }
        catch (error) { recordCooldown(); throw error; }
        // Persist completion even when the component unmounted during the
        // request, so another Admin route/tab keeps the remaining pause.
        if (draft !== null) recordCooldown();
        if (stopped) return;
        if (draft === null) {
          idle = true; notify(options.onIdle, undefined); return;
        }
        notify(options.onDraft, draft);
      }
    };
    try {
      if (options.withLock) await options.withLock(drain); else await drain();
      signalState({ status: 'waiting' });
    } catch (error) {
      failed = true;
      signedOut = error instanceof RunnerError && error.signedOut;
      signalState({ status: signedOut ? 'signed_out' : 'error', message: error instanceof RunnerError ? error.message : 'Automatic draft generation will check the queue again later.' });
      if (!stopped) notify(options.onError, undefined);
    } finally {
      active = false;
      // A settings save during an idle check should start its new work now.
      // Failures never trigger an immediate replay of an ambiguous request.
      const immediate = wakeRequested && idle && !failed;
      wakeRequested = false; schedule(immediate ? 0 : SOURCE_DRAFT_POLL_MS);
    }
  }
  function wake() {
    if (stopped || signedOut) return;
    if (active) { wakeRequested = true; return; }
    cancelTimer(); void run();
  }
  wake();
  return { wake, stop() {
    stopped = true; wakeRequested = false; cancelTimer();
    const resume = resumePause; resumePause = null; resume?.();
    // Do not abort a claimed job on a component unmount. Let its request finish;
    // no subsequent request is launched, and database leases survive tab exits.
  } };
}
