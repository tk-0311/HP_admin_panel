import {redirect} from 'next/navigation';
import {requireAdmin,HttpError} from '../../lib/server';
import Dashboard from './dashboard';
export const dynamic='force-dynamic';
export default async function Admin(){try{await requireAdmin();}catch(e){if(e instanceof HttpError && [401,403].includes(e.status)) redirect('/login'+(e.status===403?'?error=forbidden':''));throw e;}return <Dashboard/>;}
