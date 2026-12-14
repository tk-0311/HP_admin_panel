import { requireAdminPage } from '../../../lib/server';
import { COMMUNITY_INSIGHTS_PATH } from '../../../lib/admin-navigation';
import Dashboard from '../dashboard';

export const dynamic = 'force-dynamic';
export default async function CommunityInsightsPage() {
  await requireAdminPage(COMMUNITY_INSIGHTS_PATH);
  return <Dashboard initialView="signals" />;
}
