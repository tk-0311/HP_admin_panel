import { requireAdminPage } from '../../../lib/server';
import { SOURCES_PATH } from '../../../lib/admin-navigation';
import Dashboard from '../dashboard';

export const dynamic = 'force-dynamic';

export default async function SourcesPage() {
  await requireAdminPage(SOURCES_PATH);
  return <Dashboard initialView="sources" />;
}
