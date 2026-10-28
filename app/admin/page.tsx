import {requireAdminPage} from '../../lib/server';
import Dashboard from './dashboard';
export const dynamic='force-dynamic';
export default async function Admin(){await requireAdminPage();return <Dashboard/>;}
