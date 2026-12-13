import { imageDescriptionBackfillResponse } from '../../../../lib/image-description-backfill';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function POST(request: Request) {
  return imageDescriptionBackfillResponse(request);
}
