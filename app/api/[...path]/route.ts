import { NextResponse } from 'next/server';
import { requireAdmin, checkCsrf, supabase, normalizeProfile, HttpError, logout } from '../../../lib/server';
import { mediaPayload } from '../../../lib/validation';
export const dynamic='force-dynamic';
async function handle(request:Request) {
 try {
 const {session,profile}=await requireAdmin(); const token=session.accessToken, path=new URL(request.url).pathname, method=request.method;
 const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});
 if(method==='GET') {
 if(path==='/api/session') return json({profile:normalizeProfile(profile),csrfToken:session.csrf});
 if(path==='/api/dashboard') {
  const dashboard=await supabase('/rest/v1/rpc/get_admin_dashboard',token,'POST',{});
  return json({
   ...dashboard,
   users:dashboard.users.map((user:Record<string,unknown>)=>({...user,joinedAt:user.joined_at})),
   analytics:Object.fromEntries(Object.entries(dashboard.analytics).map(([key,value])=>[key.replace(/_([a-z])/g,(_,letter:string)=>letter.toUpperCase()),value])),
  });
 }
 }
 if(['POST','PUT','DELETE'].includes(method)) {
 checkCsrf(request,session);
 if(path==='/api/logout' && method==='POST') {await logout(token);return json({ok:true});}
 const match=path.match(/^\/api\/media\/([a-f0-9-]{36})$/i);
 if((path==='/api/media' && method==='POST') || (match && ['PUT','DELETE'].includes(method))) {
 let body:Record<string,unknown>={};
 if(method!=='DELETE') { const text=await request.text(); if(Buffer.byteLength(text)>100000) return json({error:'Request body too large.'},413); try {body=JSON.parse(text); if(!body || Array.isArray(body) || typeof body!=='object') throw Error();}catch{return json({error:'Request body must be valid JSON.'},400);} }
 if(method==='DELETE') {
  const deleted=await supabase('/rest/v1/rpc/admin_delete_generation',token,'POST',{p_id:match?.[1]});
  return deleted?json({id:match?.[1]}):json({error:'Generation not found.'},404);
 }
 let payload;try {payload=mediaPayload(body,true);}catch(e){return json({error:(e as Error).message},400);}
 const saved=await supabase('/rest/v1/rpc/admin_save_generation',token,'POST',{
  p_id:match?.[1] || null,
  p_user_id:payload.user_id,
  p_caption:payload.caption,
  p_situation:payload.situation,
  p_style:payload.style,
  p_model:payload.model,
 });
 if(!saved) return json({error:'Generation not found.'},404);
 return json({id:saved},method==='POST'?201:200);
 }
 }
 return json({error:'Not found.'},404);
 }catch(e){return NextResponse.json({error:e instanceof HttpError?e.message:'Request failed.'},{status:e instanceof HttpError?e.status:500,headers:{'Cache-Control':'no-store'}});}
}
export {handle as GET,handle as POST,handle as PUT,handle as DELETE,handle as PATCH,handle as HEAD,handle as OPTIONS};
