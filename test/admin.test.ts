import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mediaPayload,isAdmin} from '../lib/validation';

test('strict role authorization and caption validation',()=>{
 for(const role of ['user','Admin','true',true,null,undefined]) assert.equal(isAdmin({role}),false);
 assert.equal(isAdmin({role:'admin'}),true);
 assert.throws(()=>mediaPayload({},true));
 assert.throws(()=>mediaPayload({type:'video'},false));
 assert.throws(()=>mediaPayload({creatorId:'bad'},false));
 assert.throws(()=>mediaPayload({prompt:'Short'},true));
 assert.deepEqual(mediaPayload({title:' Updated ',prompt:' A longer situation ',creatorId:'11111111-1111-4111-8111-111111111111'},false),{caption:'Updated',situation:'A longer situation',user_id:'11111111-1111-4111-8111-111111111111'});
 const created=mediaPayload({title:' Work ',prompt:' A longer situation ',creatorId:'11111111-1111-4111-8111-111111111111',model:'Gemini'},true);
 assert.equal(created.caption,'Work');assert.equal(created.style,'dry');assert.equal(created.model,'Gemini');
});

test('production routes: PKCE cookies, role checks, CSRF, CRUD and logout',async()=>{
 let role:unknown='admin';let verifier='';let mutations=0;
 const id='11111111-1111-4111-8111-111111111111';
 let media:any[]=[{id,title:'First caption',creatorId:id,type:'dry',model:'Gemini',prompt:'A longer situation',createdAt:new Date().toISOString(),likes:0,dislikes:0,rating:0,status:'Published',creator:'Admin'}];
 const mock=createServer(async(req,res)=>{
  let text='';for await(const part of req)text+=part;const body=text?JSON.parse(text):{};const path=new URL(req.url!,'http://localhost');res.setHeader('Content-Type','application/json');
  let data:unknown={};
  if(path.pathname==='/auth/v1/token'){verifier=body.code_verifier;data={access_token:'access',refresh_token:'refresh',expires_in:3600,token_type:'bearer',user:{id,email:'admin@example.com',identities:[{provider:'google'}]}};}
  else if(path.pathname==='/auth/v1/user')data={id,email:'admin@example.com',identities:[{provider:'google'}]};
  else if(path.pathname==='/auth/v1/logout')data={};
  else if(path.pathname==='/rest/v1/profiles')data=[{user_id:id,username:'Admin',role,created_at:new Date().toISOString()}];
  else if(path.pathname==='/rest/v1/rpc/get_admin_dashboard')data={users:[{id,name:'Admin',email:'admin@example.com',role:'admin',joined_at:'2026-10-01'}],media,ratings:[],analytics:{daily_counts:[],formats:{dry:1},media_count:media.length}};
  else if(path.pathname==='/rest/v1/rpc/admin_save_generation'){mutations++;media.push({...body,id,title:body.p_caption,creatorId:body.p_user_id,prompt:body.p_situation,type:body.p_style,model:body.p_model,createdAt:new Date().toISOString(),status:'Published',creator:'Admin'});data=id;}
  else if(path.pathname==='/rest/v1/rpc/admin_delete_generation'){mutations++;media=[];data=true;}
  res.end(JSON.stringify(data));
 });
 mock.listen(0,'127.0.0.1');await once(mock,'listening');const address=mock.address() as {port:number};
 const portProbe=createServer();portProbe.listen(0,'127.0.0.1');await once(portProbe,'listening');const port=(portProbe.address() as {port:number}).port;await new Promise<void>((resolve,reject)=>portProbe.close(e=>e?reject(e):resolve()));
 const base=`http://127.0.0.1:${port}`;
 const callbackUrl=`https://127.0.0.1:${port}/auth/callback`;
 const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{env:{...process.env,SUPABASE_URL:`http://127.0.0.1:${address.port}`,SUPABASE_PUBLISHABLE_KEY:'test-key',SUPABASE_CALLBACK_URL:callbackUrl},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
 const jar=new Map<string,string>();
 const absorbCookies=(response:Response)=>{
  for(const line of response.headers.getSetCookie()){
   const [pair,...attributes]=line.split(';');const split=pair.indexOf('=');
   if(split<1)continue;
   const name=pair.slice(0,split),value=pair.slice(split+1);
   if(attributes.some(attribute=>attribute.trim().toLowerCase()==='max-age=0'))jar.delete(name);
   else jar.set(name,value);
  }
 };
 const request=async(path:string,options:RequestInit={})=>{
  const headers=new Headers(options.headers);
  if(!headers.has('cookie')&&jar.size)headers.set('cookie',[...jar].map(([name,value])=>`${name}=${value}`).join('; '));
  const response=await fetch(base+path,{redirect:'manual',...options,headers});
  absorbCookies(response);
  return response;
 };
 try {
  let ready=false;for(let n=0;n<100;n++){if(child.exitCode!==null)throw Error(output);try{if((await request('/login')).status===200){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,output);
  const login=await request('/login');assert.match(await login.text(),/Continue with Google/);
  assert.equal((await request('/admin')).status,307);
  assert.equal((await request('/api/unknown')).status,401);
  assert.match((await request('/auth/callback?code=bad')).headers.get('location')!,/error=oauth/);
  async function signIn(){
   const start=await request('/auth/google');
   const destination=start.headers.get('location')!;
   assert.equal(start.status,307,`OAuth start failed: ${destination}`);
   const location=new URL(destination);
   assert.equal(location.searchParams.get('provider'),'google',`OAuth redirected to ${location.href}`);
   assert.equal(location.searchParams.get('redirect_to'),callbackUrl);
   assert.equal(location.searchParams.get('code_challenge_method'),'s256');
   assert.ok([...jar.keys()].some(name=>name.includes('code-verifier')));
   const callback=await request('/auth/callback?code=approved');
   return {callback,challenge:location.searchParams.get('code_challenge')};
  }
  const {callback,challenge}=await signIn();
  assert.equal(callback.status,307);assert.match(callback.headers.get('location')!,/\/admin$/);
  const {createHash}=await import('node:crypto');assert.equal(createHash('sha256').update(verifier).digest('base64url'),challenge);
  assert.ok([...jar.keys()].some(name=>name.includes('auth-token')));
  assert.ok(jar.has('studio_admin_csrf'));
  assert.equal((await request('/admin')).status,200);
  const session=await (await request('/api/session')).json();assert.ok(session.csrfToken);assert.equal(session.profile.is_superadmin,true);assert.equal(session.profile.role,'admin');assert.equal(session.accessToken,undefined);
  const dashboardResponse=await request('/api/dashboard');assert.equal(dashboardResponse.status,200);const dashboard=await dashboardResponse.json();assert.equal(dashboard.users[0].joinedAt,'2026-10-01');assert.equal(dashboard.analytics.mediaCount,media.length);
  const noCsrfHeaders={'Content-Type':'application/json'};
  assert.equal((await request('/api/media',{method:'POST',headers:noCsrfHeaders,body:'{}'})).status,403);assert.equal(mutations,0);
  const mutationHeaders={'Content-Type':'application/json','X-CSRF-Token':session.csrfToken,origin:new URL(callbackUrl).origin};
  assert.equal((await request('/api/media',{method:'POST',headers:{...mutationHeaders,origin:'https://attacker.example'},body:'{}'})).status,403);
  assert.equal((await request('/api/media',{method:'POST',headers:mutationHeaders,body:'bad'})).status,400);
  assert.equal((await request('/api/media',{method:'POST',headers:mutationHeaders,body:JSON.stringify({title:'New',creatorId:id,prompt:'A longer situation',model:'Gemini',type:'dry'})})).status,201);
  assert.equal((await request('/api/media/'+id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({title:'Updated',creatorId:id,prompt:'A longer situation',model:'Gemini',type:'dry'})})).status,200);
  assert.equal((await request('/api/media/'+id,{method:'DELETE',headers:{'X-CSRF-Token':session.csrfToken,origin:new URL(callbackUrl).origin}})).status,200);assert.equal(mutations,3);
  role='user';assert.equal((await request('/api/dashboard')).status,403);
  assert.match((await signIn()).callback.headers.get('location')!,/error=forbidden/);
  role='admin';
  const adminSignIn=await signIn();assert.match(adminSignIn.callback.headers.get('location')!,/\/admin$/);
  const adminSession=await (await request('/api/session')).json();
  assert.equal((await request('/api/logout',{method:'POST',headers:{'X-CSRF-Token':adminSession.csrfToken,origin:new URL(callbackUrl).origin}})).status,200);
  assert.equal((await request('/api/dashboard')).status,401);
 } finally {if(child.exitCode===null){child.kill('SIGTERM');await once(child,'exit');}await new Promise<void>((resolve,reject)=>mock.close(e=>e?reject(e):resolve()));}
});
