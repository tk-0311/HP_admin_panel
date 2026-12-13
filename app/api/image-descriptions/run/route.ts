import { imageDescriptionManualRunResponse } from '../../../../lib/image-description-manual-run';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function POST(request: Request) {
  return imageDescriptionManualRunResponse(request);
}
