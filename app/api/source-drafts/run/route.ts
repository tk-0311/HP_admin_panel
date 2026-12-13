import { trackAdminRequest } from '../../../../lib/admin-telemetry';
import { sourceDraftWorkerResponse } from '../../../../lib/source-draft-worker';
import { readSourceJson } from '../../../../lib/source-ingest-server';
import { checkCsrf, HttpError, requireAdmin } from '../../../../lib/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;
export async function POST(request: Request) {
  const startedAt = performance.now();
  try {
    const { client, csrf } = await requireAdmin();
    return await trackAdminRequest(client, {route:'source.draft.run',method:request.method,activity:'job',startedAt}, async () => {
    await checkCsrf(request, csrf);
    try {
      const body = await readSourceJson(request, 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new Error();
    } catch { throw new HttpError(400, 'Send an empty JSON object.'); }
    const { data: { session }, error } = await client.auth.getSession();
    if (error || !session?.access_token) throw new HttpError(401, 'Sign in again before generating source drafts.');
    const response = await sourceDraftWorkerResponse(new Request(new URL('/api/source-drafts/job', request.url), {
      method: 'POST', headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }, body: '{}',
    }));
    response.headers.set('Vary', 'Cookie');
    return response;
    });
  } catch (error) {
    return Response.json({ error: error instanceof HttpError ? error.message : 'Could not start source draft generation.' }, {
      status: error instanceof HttpError ? error.status : 500,
      headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
    });
  }
}
