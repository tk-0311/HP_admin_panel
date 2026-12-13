export type ImageDescriptionProgress = { processed: number; cached: number; failed: number; requests: number; done: boolean };

export async function runImageDescriptions(csrf: string, onProgress: (progress: ImageDescriptionProgress) => void, transport: typeof fetch = fetch): Promise<ImageDescriptionProgress> {
  const total: ImageDescriptionProgress = { processed: 0, cached: 0, failed: 0, requests: 0, done: false };
  onProgress({ ...total });
  for (let index = 0; index < 100; index++) {
    let response: Response;
    try {
      response = await transport('/api/image-descriptions/run', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: '{}', signal: AbortSignal.timeout(75000),
      });
    } catch { throw new Error('The description run stopped because the server could not be reached. Completed images are saved.'); }
    if (!response.ok) {
      throw new Error(response.status === 401 ? 'Sign in again before continuing image descriptions.'
        : response.status === 403 ? 'This session cannot fill image descriptions. Refresh and try again.'
        : response.status === 503 ? 'The image-description service is unavailable. Completed images are saved.'
        : 'The description run stopped. Completed images are saved; refresh before trying again.');
    }
    let batch: Record<string, unknown>;
    try { batch = await response.json(); } catch { throw new Error('The image-description progress could not be verified.'); }
    if (!batch || batch.version !== 1 || typeof batch.done !== 'boolean'
      || !['processed', 'cached', 'failed'].every(key => batch[key] === 0 || batch[key] === 1)
      || Number(batch.processed) + Number(batch.cached) + Number(batch.failed) !== (batch.done ? 0 : 1)) {
      throw new Error('The image-description progress could not be verified.');
    }
    total.requests++;
    total.processed += Number(batch.processed); total.cached += Number(batch.cached); total.failed += Number(batch.failed); total.done = batch.done;
    onProgress({ ...total });
    if (total.done || total.failed > 0) break;
  }
  return total;
}
