import { requireAdminPage } from '../../../lib/server';
import { IMAGES_PATH } from '../../../lib/admin-navigation';
import Dashboard from '../dashboard';

export const dynamic = 'force-dynamic';
export default async function ImagesPage() {
  await requireAdminPage(IMAGES_PATH);
  return <Dashboard initialView="images" />;
}
