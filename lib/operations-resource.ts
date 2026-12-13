export type OperationsResourceState<T> = {
  key: string;
  data: T | null;
  loading: boolean;
  error: string;
  updatedAt: number | null;
};

export function emptyOperationsResource<T>(): OperationsResourceState<T> {
  return { key: '', data: null, loading: false, error: '', updatedAt: null };
}

// Each resource owns its request lifetime. An older response cannot change a
// newer selection, even if a transport ignores AbortSignal.
export function createOperationsResource<T>(
  publish: (state: OperationsResourceState<T>) => void,
  now: () => number = Date.now,
) {
  let state = emptyOperationsResource<T>();
  let sequence = 0;
  let controller: AbortController | null = null;
  let disposed = false;
  return {
    async refresh(key: string, load: (signal: AbortSignal) => Promise<T>, force = false) {
      if (disposed || (!force && state.key === key && state.loading)) return;
      const request = ++sequence;
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      state = state.key === key ? { ...state, loading: true, error: '' }
        : { ...emptyOperationsResource<T>(), key, loading: true };
      publish(state);
      try {
        const data = await load(signal);
        if (disposed || request !== sequence || signal.aborted) return;
        state = { key, data, loading: false, error: '', updatedAt: now() };
        publish(state);
      } catch (error) {
        if (disposed || request !== sequence || signal.aborted) return;
        state = { ...state, loading: false, error: error instanceof Error ? error.message : 'Could not load operations data.' };
        publish(state);
      }
    },
    dispose() { disposed = true; sequence++; controller?.abort(); },
  };
}

export function observeOperationsVisibility(
  visibility: { visibilityState: string; addEventListener(type: 'visibilitychange', listener: () => void): void; removeEventListener(type: 'visibilitychange', listener: () => void): void },
  refresh: () => void,
  schedule: (callback: () => void, milliseconds: number) => () => void,
) {
  const visibleRefresh = () => { if (visibility.visibilityState === 'visible') refresh(); };
  visibleRefresh();
  const cancel = schedule(visibleRefresh, 30_000);
  visibility.addEventListener('visibilitychange', visibleRefresh);
  return () => { cancel(); visibility.removeEventListener('visibilitychange', visibleRefresh); };
}
