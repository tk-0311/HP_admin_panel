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

test('production routes: PKCE, session, authorization, CSRF, CRUD and logout',async()=>{
 let role:unknown='admin';let verifier='';let calls=0;let mutations=0;
 const id='11111111-1111-4111-8111-111111111111';
 let media:any[]=[{id,title:'First caption',creatorId:id,type:'dry',model:'Gemini',prompt:'A longer situation',createdAt:new Date().toISOString(),likes:0,dislikes:0,rating:0,status:'Published',creator:'Admin'}];
 const mock=createServer(async(req,res)=>{
 calls++;let text='';for await(const part of req)text+=part;const body=text?JSON.parse(text):{};const path=new URL(req.url!,'http://localhost');res.setHeader('Content-Type','application/json');
 let data:unknown={};
 if(path.pathname==='/auth/v1/token'){verifier=body.code_verifier;data={access_token:'access',refresh_token:'refresh',expires_in:3600};}
 else if(path.pathname==='/auth/v1/user')data={id,email:'admin@example.com',identities:[{provider:'google'}]};
 else if(path.pathname==='/rest/v1/profiles')data=[{user_id:id,username:'Admin',f_name:'',l_name:'',role,created_at:new Date().toISOString()}];
 else if(path.pathname==='/rest/v1/rpc/get_admin_dashboard')data={users:[{id,name:'Admin',email:'admin@example.com',role:'admin',joined_at:'2026-10-01'}],media,ratings:[],analytics:{daily_counts:[],formats:{dry:1},media_count:media.length}};
 else if(path.pathname==='/rest/v1/rpc/admin_save_generation'){mutations++;media.push({...body,id,title:body.p_caption,creatorId:body.p_user_id,prompt:body.p_situation,type:body.p_style,model:body.p_model,createdAt:new Date().toISOString(),status:'Published',creator:'Admin'});data=id;}
 else if(path.pathname==='/rest/v1/rpc/admin_delete_generation'){mutations++;media=[];data=true;}
 res.end(JSON.stringify(data));
 });
 mock.listen(0,'127.0.0.1');await once(mock,'listening');const address=mock.address() as {port:number};
 const base='http://localhost:4300';
 const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--port','4300'],{env:{...process.env,SUPABASE_URL:`http://127.0.0.1:${address.port}`,SUPABASE_PUBLISHABLE_KEY:'test-key',SUPABASE_CALLBACK_URL:base+'/auth/callback'},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
 const request=(path:string,options:RequestInit={})=>fetch(base+path,{redirect:'manual',...options});
 try {
 let ready=false;for(let n=0;n<100;n++){if(child.exitCode!==null)throw Error(output);try{if((await request('/login')).status===200){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,output);
 const login=await request('/login');assert.match(await login.text(),/Continue with Google/);
 assert.equal((await request('/admin')).status,307);
 assert.equal((await request('/api/media')).status,401);assert.equal((await request('/api/unknown')).status,401);assert.equal((await request('/api/media',{method:'OPTIONS'})).status,401);assert.equal(calls,0);
 assert.match((await request('/auth/callback?code=bad')).headers.get('location')!,/error=oauth/);
 async function signIn(){const start=await request('/auth/google');const location=new URL(start.headers.get('location')!);assert.equal(location.searchParams.get('provider'),'google');assert.equal(location.searchParams.get('code_challenge_method'),'s256');const cookie=start.headers.getSetCookie().find(c=>c.startsWith('studio_oauth_state='))!.split(';')[0];const callback=await request('/auth/callback?code=approved',{headers:{cookie}});return {callback,oauthCookie:cookie,challenge:location.searchParams.get('code_challenge')};}
 const {callback,challenge,oauthCookie}=await signIn();assert.match((await request('/auth/callback?code=replayed',{headers:{cookie:oauthCookie}})).headers.get('location')!,/error=oauth/);assert.equal(callback.status,307);assert.match(callback.headers.get('location')!,/\/admin$/);
 const {createHash}=await import('node:crypto');assert.equal(createHash('sha256').update(verifier).digest('base64url'),challenge);
 const setCookie=callback.headers.getSetCookie().find(c=>c.startsWith('studio_admin_session='))!;assert.match(setCookie,/HttpOnly/i);assert.match(setCookie,/Secure/i);const cookie=setCookie.split(';')[0];const headers={cookie};
 assert.equal((await request('/admin',{headers})).status,200);
 const session=await (await request('/api/session',{headers})).json();assert.ok(session.csrfToken);assert.equal(session.profile.is_superadmin,true);assert.equal(session.profile.role,'admin');assert.equal(session.accessToken,undefined);
 const dashboardResponse=await request('/api/dashboard',{headers});assert.equal(dashboardResponse.status,200);const dashboard=await dashboardResponse.json();assert.equal(dashboard.users[0].joinedAt,'2026-10-01');assert.equal(dashboard.analytics.mediaCount,media.length);
 assert.equal((await request('/api/media',{method:'POST',headers,body:'{}'})).status,403);assert.equal(mutations,0);
 const mutationHeaders={...headers,'Content-Type':'application/json','X-CSRF-Token':session.csrfToken,origin:base};
 assert.equal((await request('/api/media',{method:'POST',headers:{...mutationHeaders,origin:'https://attacker.example'},body:'{}'})).status,403);
 assert.equal((await request('/api/media',{method:'POST',headers:mutationHeaders,body:'bad'})).status,400);
 assert.equal((await request('/api/media',{method:'POST',headers:mutationHeaders,body:JSON.stringify({title:'New',creatorId:id,prompt:'A longer situation',model:'Gemini',type:'dry'})})).status,201);
 assert.equal((await request('/api/media/'+id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({title:'Updated',creatorId:id,prompt:'A longer situation',model:'Gemini',type:'dry'})})).status,200);
 assert.equal((await request('/api/media/'+id,{method:'DELETE',headers:mutationHeaders})).status,200);assert.equal(mutations,3);
 role='user';assert.equal((await request('/api/media',{headers})).status,403);assert.equal((await request('/api/session',{headers})).status,401);
 assert.match((await signIn()).callback.headers.get('location')!,/error=forbidden/);
 role='admin';const again=await signIn();const cookie2=again.callback.headers.getSetCookie().find(c=>c.startsWith('studio_admin_session='))!.split(';')[0];const session2=await (await request('/api/session',{headers:{cookie:cookie2}})).json();
 assert.equal((await request('/api/logout',{method:'POST',headers:{cookie:cookie2,'x-csrf-token':session2.csrfToken,origin:base}})).status,200);assert.equal((await request('/api/users',{headers:{cookie:cookie2}})).status,401);
 } finally {child.kill('SIGTERM');await once(child,'exit');await new Promise<void>((resolve,reject)=>mock.close(e=>e?reject(e):resolve()));}
});
