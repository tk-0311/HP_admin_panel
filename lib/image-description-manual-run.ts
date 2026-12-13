import { trackAdminRequest } from './admin-telemetry';
import { imageDescriptionBackfillResponse } from './image-description-backfill';
import { readSourceJson } from './source-ingest-server';
import { checkCsrf, HttpError, requireAdmin } from './server';

type Dependencies = {
  requireAdmin: typeof requireAdmin; checkCsrf: typeof checkCsrf;
  run: typeof imageDescriptionBackfillResponse;
};
const defaults: Dependencies = { requireAdmin, checkCsrf, run: imageDescriptionBackfillResponse };
const json = (error: string, status: number) => Response.json({ error }, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } });

export async function imageDescriptionManualRunResponse(request: Request, dependencies: Partial<Dependencies> = {}): Promise<Response> {
  const startedAt = performance.now();
  const deps = { ...defaults, ...dependencies };
  try {
    const { client, csrf } = await deps.requireAdmin();
    return await trackAdminRequest(client, {route:'image.description.run',method:request.method,activity:'job',startedAt}, async () => {
    await deps.checkCsrf(request, csrf);
    try {
      const body = await readSourceJson(request, 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new Error();
    } catch { return json('Send an empty JSON object.', 400); }
    const { data: { session }, error } = await client.auth.getSession();
    if (error || !session?.access_token) return json('Sign in again before filling image descriptions.', 401);
    // Keep the existing browser session on the server. The bearer-only worker
    // repeats identity and Admin checks before it can claim an image.
    const response = await deps.run(new Request(new URL('/api/image-descriptions/backfill', request.url), {
      method: 'POST', headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }, body: '{}',
    }));
    response.headers.set('Vary', 'Cookie');
    return response;
    });
  } catch (error) {
    return json(error instanceof HttpError ? error.message : 'Could not start the image-description run.', error instanceof HttpError ? error.status : 500);
  }
}
