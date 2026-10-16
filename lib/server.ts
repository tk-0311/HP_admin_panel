import 'server-only';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { isAdmin } from './validation';
export type Row = Record<string, any>;
type Session = { accessToken: string; refreshToken: string; userId: string; email: string; expires: number; tokenExpires: number; csrf: string };
type Pending = { verifier: string; expires: number };
const globalStore = globalThis as typeof globalThis & { studioSessions?: Map<string,Session>; studioPending?: Map<string,Pending> };
const sessions = globalStore.studioSessions ??= new Map();
const pending = globalStore.studioPending ??= new Map();
export const cookieOptions = { httpOnly:true, secure:process.env.NODE_ENV === 'production', sameSite:'lax' as const, path:'/' };
export class HttpError extends Error { constructor(public status:number,message:string) { super(message); } }
export const random = () => randomBytes(32).toString('base64url');
export async function supabase(endpoint:string, token?:string, method='GET', body?:unknown) {
 const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/,'');
 const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
 if (!url || !key) throw new HttpError(503,'Supabase is not configured.');
 const response = await fetch(url+endpoint,{method,cache:'no-store',headers:{apikey:key,'Content-Type':'application/json',Prefer:'return=representation',...(token?{Authorization:`Bearer ${token}`}:{})},...(body === undefined?{}:{body:JSON.stringify(body)})});
 const text = await response.text();
 const data = text ? JSON.parse(text) : null;
 if (!response.ok) throw new HttpError(response.status >= 500 ? 502 : response.status, 'Supabase request failed.');
 return data;
}
export async function requireAdmin() {
 const jar = await cookies(); const id = jar.get('studio_admin_session')?.value || ''; const session = sessions.get(id);
 if (!session || session.expires <= Date.now()) { sessions.delete(id); throw new HttpError(401,'Google sign-in required.'); }
 if (session.tokenExpires < Date.now()+60000) {
  try { const t = await supabase('/auth/v1/token?grant_type=refresh_token',undefined,'POST',{refresh_token:session.refreshToken}); session.accessToken=t.access_token; session.refreshToken=t.refresh_token; session.tokenExpires=Date.now()+t.expires_in*1000; }
  catch { sessions.delete(id); throw new HttpError(401,'Your sign-in has expired.'); }
 }
 const rows = await supabase('/rest/v1/profiles?'+new URLSearchParams({select:'user_id,username,role,created_at',user_id:`eq.${session.userId}`,limit:'1'}),session.accessToken);
 if (!isAdmin(rows?.[0])) { sessions.delete(id); throw new HttpError(403,'Admin access required.'); }
 rows[0].email = session.email;
 return {session,profile:rows[0] as Row};
}
export function checkCsrf(request:Request, session:Session) {
 const value=request.headers.get('x-csrf-token') || '';
 const origin=request.headers.get('origin');
 const expected=new URL(process.env.SUPABASE_CALLBACK_URL || request.url).origin;
 const supplied=Buffer.from(value), stored=Buffer.from(session.csrf);
 if ((origin && origin !== expected) || supplied.length !== stored.length || !timingSafeEqual(supplied,stored)) throw new HttpError(403,'Invalid request token.');
}
export async function beginLogin() {
 for (const [key,value] of pending) if(value.expires<Date.now()) pending.delete(key);
 for (const [key,value] of sessions) if(value.expires<Date.now()) sessions.delete(key);
 const state=random(), verifier=random(); pending.set(state,{verifier,expires:Date.now()+600000});
 (await cookies()).set('studio_oauth_state',state,{...cookieOptions,maxAge:600});
 const url=process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
 if (!url) throw new HttpError(503,'Supabase is not configured.');
 return `${url}/auth/v1/authorize?${new URLSearchParams({provider:'google',redirect_to:process.env.SUPABASE_CALLBACK_URL || 'http://localhost:4300/auth/callback',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'s256'})}`;
}
export async function completeLogin(url:URL) {
 const jar=await cookies(), state=jar.get('studio_oauth_state')?.value || '', attempt=pending.get(state); pending.delete(state); jar.delete('studio_oauth_state');
 if (!attempt || attempt.expires<Date.now() || !url.searchParams.get('code') || url.searchParams.has('error')) throw new HttpError(400,'Invalid OAuth callback.');
 const t=await supabase('/auth/v1/token?grant_type=pkce',undefined,'POST',{auth_code:url.searchParams.get('code'),code_verifier:attempt.verifier});
 if(!t?.access_token || !t?.refresh_token) throw new HttpError(401,'Invalid session.');
 const identity=await supabase('/auth/v1/user',t.access_token);
 if(!identity?.id || !identity.identities?.some((i:Row)=>i.provider==='google')) throw new HttpError(403,'Google sign-in required.');
 const rows=await supabase('/rest/v1/profiles?'+new URLSearchParams({select:'user_id,username,role,created_at',user_id:`eq.${identity.id}`,limit:'1'}),t.access_token);
 if(!isAdmin(rows?.[0])) throw new HttpError(403,'Admin access required.');
 const old=jar.get('studio_admin_session')?.value; if(old) sessions.delete(old);
 const id=random(); sessions.set(id,{accessToken:t.access_token,refreshToken:t.refresh_token,userId:identity.id,email:identity.email || '',expires:Date.now()+28800000,tokenExpires:Date.now()+(t.expires_in || 3600)*1000,csrf:random()});
 jar.set('studio_admin_session',id,{...cookieOptions,maxAge:28800});
}
export async function logout(token:string) { const jar=await cookies(); sessions.delete(jar.get('studio_admin_session')?.value || ''); jar.delete('studio_admin_session'); await supabase('/auth/v1/logout',token,'POST').catch(()=>{}); }
export function normalizeProfile(p:Row) {
 const name=[p.f_name,p.l_name].filter((part:unknown)=>typeof part==='string' && part.trim()).join(' ');
 return {...p,id:p.user_id || p.id,name:p.name || name || p.username || p.email || 'Creator',avatar:p.avatar_url,joinedAt:p.joined_at || p.created_at,is_superadmin:p.role==='admin'};
}
