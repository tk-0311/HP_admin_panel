import { requireAdminPage } from '../../../lib/server';
import { WHITELISTED_EMAILS_PATH } from '../../../lib/admin-navigation';
import Dashboard from '../dashboard';

export const dynamic = 'force-dynamic';

export default async function WhitelistedEmailsPage() {
  await requireAdminPage(WHITELISTED_EMAILS_PATH);
  return <Dashboard initialView="whitelisted-emails" />;
}
