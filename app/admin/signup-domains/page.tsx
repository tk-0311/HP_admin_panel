import { requireAdminPage } from '../../../lib/server';
import { SIGNUP_DOMAINS_PATH } from '../../../lib/admin-navigation';
import Dashboard from '../dashboard';

export const dynamic = 'force-dynamic';

export default async function SignupDomainsPage() {
  await requireAdminPage(SIGNUP_DOMAINS_PATH);
  return <Dashboard initialView="signup-domains" />;
}
