import { requireAdminPage } from '../../../lib/server';
import { REPORTS_PATH } from '../../../lib/admin-navigation';
import { moderationId } from '../../../lib/moderation';
import Dashboard from '../dashboard';

export const dynamic = 'force-dynamic';
export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  let generationId: string | null = null;
  try { if (params.generation_id) generationId = moderationId(params.generation_id); } catch { /* Invalid filters fall back to all reports. */ }
  await requireAdminPage(`${REPORTS_PATH}${generationId ? `?generation_id=${generationId}` : ''}`);
  return <Dashboard initialView="reports" initialGenerationId={generationId} />;
}
