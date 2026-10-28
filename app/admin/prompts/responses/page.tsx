import { requireAdminPage } from '../../../../lib/server';
import { RESPONSE_HISTORY_PATH } from '../../../../lib/admin-navigation';
import Dashboard from '../../dashboard';

export const dynamic = 'force-dynamic';

export default async function ChainResponsesPage() {
  await requireAdminPage(RESPONSE_HISTORY_PATH);
  return <Dashboard initialView="prompt-responses" />;
}
