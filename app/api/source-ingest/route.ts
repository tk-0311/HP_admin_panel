import { sourceIngestResponse } from '../../../lib/source-ingest-server';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) { return sourceIngestResponse(request); }
