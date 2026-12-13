import { sourceDraftWorkerResponse } from '../../../../lib/source-draft-worker';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;
export async function POST(request: Request) {
  return sourceDraftWorkerResponse(request);
}
