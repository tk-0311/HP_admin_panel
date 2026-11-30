import { requireAdminPage } from '../../../lib/server';
import { KEYWORDS_PATH } from '../../../lib/admin-navigation';
import Dashboard from '../dashboard';

export const dynamic = 'force-dynamic';

export default async function KeywordsPage() {
  await requireAdminPage(KEYWORDS_PATH);
  return <Dashboard initialView="keywords" />;
}
