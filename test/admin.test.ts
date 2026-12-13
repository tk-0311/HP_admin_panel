import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer,request as httpRequest} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mediaPayload,isAdmin} from '../lib/validation';
import {buildImageCaptionPrompt,imageFileError,matchesImageSignature,parseCaptionOptions,parseHumorStyle} from '../lib/caption-generation';
import {buildCaptionStagePrompt,parseCaptionPromptChain} from '../lib/prompt-chain';
import {modelPayload,selectModel,type ModelCatalog} from '../lib/ai-models';
import {trustedAdminOrigin} from '../lib/auth-origin';
import {verifyServiceRequest} from '../lib/service-signature';

test('OAuth request origins trust only the stable host and this Vercel deployment',()=>{
 const configured='https://admin.example/auth/callback';
 const deployment={VERCEL_URL:'admin-deployment-owner.vercel.app',VERCEL_BRANCH_URL:'admin-git-main-owner.vercel.app'};
 for(const origin of ['https://admin.example',`https://${deployment.VERCEL_URL}`,`https://${deployment.VERCEL_BRANCH_URL}`]){
  assert.equal(trustedAdminOrigin(new Request(`${origin}/auth/google`),configured,deployment),origin);
 }
 const internalRequest=new Request('http://127.0.0.1:4300/auth/google',{headers:{host:deployment.VERCEL_URL,'x-forwarded-host':'attacker.example'}});
 assert.equal(trustedAdminOrigin(internalRequest,configured,deployment),`https://${deployment.VERCEL_URL}`);
 for(const host of ['attacker.example','another-project.vercel.app',`${deployment.VERCEL_URL}.attacker.example`,`attacker.example@${deployment.VERCEL_URL}`]){
  const request=new Request('http://127.0.0.1:4300/auth/google',{headers:{host,'x-forwarded-host':deployment.VERCEL_URL}});
  assert.equal(trustedAdminOrigin(request,configured,deployment),null);
 }
 for(const value of [`https://${deployment.VERCEL_URL}`,`${deployment.VERCEL_URL}/path`,`${deployment.VERCEL_URL}@attacker.example`]){
  assert.equal(trustedAdminOrigin(new Request(`https://${deployment.VERCEL_URL}/auth/google`),configured,{VERCEL_URL:value}),null);
 }
});

test('model validation and selection only allow registered provider models',()=>{
 assert.deepEqual(modelPayload({name:' Flash ',model_id:' gemini-flash '}),{name:'Flash',model_id:'gemini-flash',provider:'gemini',api_base_url:null});
 for(const value of [null,[],{}, {name:'Name',model_id:'https://example.com'}, {name:'Name',model_id:'gemini-flash',provider:'unknown'}, {name:'x'.repeat(81),model_id:'gemini-flash'}]) assert.throws(()=>modelPayload(value));
 const catalog:ModelCatalog={models:[{id:'first',name:'First',model_id:'gemini-first',provider:'gemini'},{id:'second',name:'Second',model_id:'gemini-second',provider:'gemini'}],defaults:{admin_panel:'first',humor_project:'second'}};
 assert.equal(selectModel(catalog,'admin_panel',null)?.model_id,'gemini-first');
 assert.equal(selectModel(catalog,'humor_project','')?.model_id,'gemini-second');
 assert.equal(selectModel(catalog,'admin_panel','second')?.model_id,'gemini-second');
 for(const value of ['deleted','gemini-first',42,{}]) assert.equal(selectModel(catalog,'admin_panel',value),undefined);
});

test('caption chains use the canonical Studio format and interpolate earlier outputs',()=>{
 const chain=parseCaptionPromptChain({id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',revision:1,name:'Captions',description:'',steps:[{id:'11111111-1111-4111-8111-111111111111',title:'Find the joke',prompt:'Find a {{style}} joke.',model_id:'22222222-2222-4222-8222-222222222222',model:'gemini-test',include_image:true,output_type:'text'},{id:'44444444-4444-4444-8444-444444444444',title:'Write options',prompt:'Create three captions from {{previous}}.',model_id:'33333333-3333-4333-8333-333333333333',model:'writer',include_image:false,output_type:'text'}]});
 assert.ok(chain);assert.match(buildCaptionStagePrompt(chain!,'dry',0),/Find a dry joke/);assert.match(buildCaptionStagePrompt(chain!,'dry',1,'A campus mishap'),/A campus mishap/);
 assert.equal(parseCaptionPromptChain({executionMode:'sequential',steps:[]}),null);
});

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
 assert.equal(parseHumorStyle('absurd'),'absurd');assert.equal(parseHumorStyle('unexpected'),null);
 assert.equal(imageFileError(12,'image/png'),null);assert.match(imageFileError(0,'image/png')!,/not empty/);assert.match(imageFileError(12,'image/svg+xml')!,/JPEG, PNG, or WebP/);
 assert.equal(matchesImageSignature(new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]),'image/png'),true);
 assert.equal(matchesImageSignature(new Uint8Array([0,0,0,0,0,0,0,0,0,0,0,0]),'image/png'),false);
 assert.match(buildImageCaptionPrompt('dry'),/attached photo/);
 assert.deepEqual(parseCaptionOptions('{"captions":["One","Two","Three"]}'),['One','Two','Three']);
 assert.throws(()=>parseCaptionOptions('{"captions":["Same","same","Different"]}'));
});

test('production routes: PKCE cookies, role checks, CSRF, CRUD and logout',async()=>{
 let role:unknown='admin';let mutations=0;let keywordMutations=0;const verifiers=new Map<string,string>();
 const id='11111111-1111-4111-8111-111111111111';
 const selectedCreatorId='12121212-1212-4212-8212-121212121212';
 const model_id='22222222-2222-4222-8222-222222222222';
 let extraModelId='33333333-3333-4333-8333-333333333333';
 let models:any[]=[{id:model_id,name:'Primary',model_id:'gemini-primary',provider:'gemini'}];
 const modelDefaults:Record<string,string>={admin_panel:model_id,humor_project:model_id};
 let media:any[]=[{id,title:'First caption',creatorId:id,type:'dry',model:'Gemini',prompt:'A longer situation',createdAt:new Date().toISOString(),likes:0,dislikes:0,rating:0,status:'Published',creator:'Admin'}];
 let promptSaves=0;let requestPageCalls=0;let requestPageArgs:any=null;let requestPageErrorCode:string|null=null;let telemetryEvents:any[]=[];
 let mockImageRelinkCalls=0;let mockImageRelinkError:string|null=null;let mockImageRelinkRows:unknown=24;
 const responseWrites:any[]=[];
 const responseRuns=[{id,surface:'humor_project',status:'completed',duration_ms:42,step_count:1,failure_phase:null,created_at:new Date().toISOString(),steps:[{index:1,position:1,title:'Writer',model:'gemini-test',modelName:'Test',provider:'gemini',includeImage:true,status:'completed',response:'Private visible model response',durationMs:42}]}];
 let responseHistoryQuery:URL|null=null;
 let restrictSignup=false;let domainMutations=0;
 let signupDomains=[{id,domain:'columbia.edu',created_at:new Date().toISOString(),updated_at:new Date().toISOString()}];
 let emailMutations=0;
 const imageId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', usedImageId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 let storedImages=[{id:imageId,bucket:'caption-images',name:`${id}/unused.png`,size:12,mime:'image/png',references:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()},
  {id:usedImageId,bucket:'caption-images',name:`${id}/published.png`,size:12,mime:'image/png',references:2,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}];
 const cachedImageVersion=storedImages[1].updatedAt;
 const imageWrites:{method:string;path:string;type:string|undefined}[]=[];let storageFailure=false, emptyStorageDelete=false;
 let pickerFixture:typeof storedImages|null=null, relinkCalls=0, lastPublishedImagePath='';
 let linkedRecordCalls=0, linkedRecordsFailure=false;
 const linkedCaptionWrites:any[]=[];let linkedCaptionError:string|null=null,linkedCaptionDeleted=true;
 const linkedDraftWrites:any[]=[];let linkedDraftError:string|null=null,linkedDraftDeleted=true;
 const linkedRecords=[{kind:'caption',id,creator:'Admin',createdAt:new Date().toISOString(),status:'Published',content:'The post linked to this photo.',style:'dry',captions:null,publishedId:id,truncated:false},
  {kind:'draft',id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',creator:'Another creator',createdAt:new Date().toISOString(),status:'Unpublished draft',content:null,style:'mixed',captions:['Private draft option one','Private draft option two','Private draft option three'],publishedId:null,truncated:false}];
 const imageBodies=new Map<string,Buffer>([
  [`caption-images/${id}/unused.png`,Buffer.from([137,80,78,71,13,10,26,10,0,0,0,1])],
  [`caption-images/${id}/published.png`,Buffer.from([137,80,78,71,13,10,26,10,0,0,0,2])],
 ]);
 let whitelistedEmails=[{id,email:'invited@outside.test',created_at:new Date().toISOString(),updated_at:new Date().toISOString()}];
 let gatewayFailure='credentials';
 const gatewayRequests:any[]=[];
 const classificationRequests:any[]=[];let classificationFailure=false;let classificationIds:unknown=['99999999-9999-4999-8999-999999999999'];
 const keywordPublicationCalls:any[]=[];let automaticKeywordWrites=0;
 const keywordPublications=new Map<string,{id:string;keywordIds:string[]}>();
 let promptChains:any[]=[
  {surface:'humor_project',id:'77777777-7777-4777-8777-777777777777',revision:1,name:'Humor captions',description:'',steps:[{id:'44444444-4444-4444-8444-444444444444',title:'Humor default',prompt:'Create captions.',enabled:true,position:0,model_id,model:'gemini-primary',include_image:true,output_type:'text'}]},
  {surface:'admin_panel',id:'88888888-8888-4888-8888-888888888888',revision:1,name:'Admin captions',description:'',steps:[{id:'55555555-5555-4555-8555-555555555555',title:'Admin default',prompt:'Create admin captions.',enabled:true,position:0,model_id,model:'gemini-primary',include_image:true,output_type:'text'}]},
 ];
 const mock=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const part of req)chunks.push(Buffer.from(part));const raw=Buffer.concat(chunks),text=raw.toString();const path=new URL(req.url!,'http://localhost');const body=text&&req.headers['content-type']?.includes('application/json')?JSON.parse(text):{};res.setHeader('Content-Type','application/json');
  let data:unknown={};
  const storageObjectMatch=decodeURIComponent(path.pathname).match(/^\/storage\/v1\/object\/(caption-images|profile-photos|profile pictures)(?:\/(.+))?$/);
  if(path.pathname==='/auth/v1/token'){verifiers.set(body.auth_code,body.code_verifier);data={access_token:'access',refresh_token:'refresh',expires_in:3600,token_type:'bearer',user:{id,email:'admin@example.com',identities:[{provider:'google'}]}};}
  else if(path.pathname==='/auth/v1/user')data={id,email:'admin@example.com',identities:[{provider:'google'}]};
  else if(path.pathname==='/auth/v1/logout')data={};
  else if(path.pathname==='/rest/v1/profiles')data=[{user_id:id,username:'Admin',role,created_at:new Date().toISOString()}];
  else if(path.pathname==='/rest/v1/caption_image_descriptions')data=[];
  else if(path.pathname==='/rest/v1/caption_image_description_sources')data=[{image_id:usedImageId,image_updated_at:cachedImageVersion,caption_image_descriptions:{description:'An image description from the shared cache.'}}];
  else if(path.pathname==='/rest/v1/rpc/configure_image_description_cache')data=true;
  else if(path.pathname==='/rest/v1/rpc/admin_list_meme_keywords')data={keywords:[{id,name:'Academics',description:'Classes, studying, and exams.',active:true,sort_order:0,revision:1,usage_count:0,updated_at:new Date().toISOString()}],total:1};
  else if(path.pathname==='/rest/v1/rpc/admin_save_meme_keyword'){keywordMutations++;data=id;}
  else if(path.pathname==='/rest/v1/ai_models'){
   if(req.method==='POST'){
    if(models.some(model=>model.model_id===body.model_id && model.provider===body.provider && (model.api_base_url || '')===(body.api_base_url || ''))){res.statusCode=409;data={code:'23505',message:'duplicate'};}
    else {extraModelId=body.id;const model={...body,has_api_key:!!body.encrypted_api_key};models.push(model);res.statusCode=201;data=model;}
   }else if(req.method==='PATCH'){
    const target=path.searchParams.get('id')?.replace(/^eq\./,'');
    models=models.map(model=>model.id===target?{...model,...body,has_api_key:!!body.encrypted_api_key}:model);
    data=models.filter(model=>model.id===target).map(model=>({id:model.id}));
   }else if(req.method==='DELETE'){
    const target=path.searchParams.get('id')?.replace(/^eq\./,'');
    if(Object.values(modelDefaults).includes(target || '') || promptChains.some(chain=>chain.steps.some((step:any)=>step.model_id===target))){res.statusCode=409;data={code:'23503',message:'default in use'};}
    else {data=models.filter(model=>model.id===target).map(model=>({id:model.id}));models=models.filter(model=>model.id!==target);}
   }else if(path.searchParams.has('id')){
    const target=path.searchParams.get('id')?.replace(/^eq\./,'');const found=models.find(model=>model.id===target);
    data=req.headers.accept?.includes('object+json')?found:(found?[found]:[]);
   }else data=models;
  }
  else if(path.pathname==='/rest/v1/ai_model_defaults'){
   if(req.method==='POST'){
    if(!models.some(model=>model.id===body.model_id)){res.statusCode=409;data={code:'23503',message:'missing model'};}
    else {modelDefaults[body.surface]=body.model_id;data=null;}
   }else data=Object.entries(modelDefaults).map(([surface,model_id])=>({surface,model_id}));
  }
  else if(path.pathname==='/rest/v1/rpc/get_admin_dashboard')data={users:[{id,name:'Admin',email:'admin@example.com',role:'admin',joined_at:'2026-10-01'},{id:selectedCreatorId,name:'Selected creator',email:'creator@example.com',role:'user',joined_at:'2026-10-01'}],media,ratings:[],analytics:{daily_counts:[],formats:{dry:1},media_count:media.length}};
  else if(['/rest/v1/rpc/get_admin_operations_metrics_v2','/rest/v1/rpc/get_admin_operations_request_page_v2'].includes(path.pathname)){res.statusCode=404;data={code:'PGRST202',message:'Function not found'};}
  else if(path.pathname==='/rest/v1/rpc/get_admin_operations_metrics')data={windowHours:body.p_window_hours,since:new Date().toISOString(),totals:{requests:10,failures:1,errorRate:10,p50Ms:12,p95Ms:25,p99Ms:40},routes:[{route:'caption-generation',method:'ACTION',requests:10,failures:1,error_rate:10,p50_ms:12,p95_ms:25,p99_ms:40}],generations:[{model:'gemini-test',requests:4,successes:3,failures:1,failure_rate:25,p50_ms:20,p95_ms:30,p99_ms:40}],chainFailures:[{context:{surface:'admin_panel',stepIndex:2,stepCount:3,stepTitle:'Refine captions',phase:'provider_response',provider:'gemini'},model:'gemini-test',providerStatus:429,failures:1}],errors:[{category:'provider_error',provider_status:429,occurrences:1}]};
  else if(path.pathname==='/rest/v1/rpc/get_admin_operations_request_page'){requestPageCalls++;requestPageArgs=body;if(requestPageErrorCode){res.statusCode=404;data={code:requestPageErrorCode,message:'Function not found',details:'',hint:''};}else data={windowHours:body.p_window_hours,total:51,offset:body.p_offset,limit:50,requests:[{id:'event-1',route:'caption.generate',method:'SERVER_ACTION',httpStatus:200,success:false,durationMs:25,errorCategory:'provider_error',providerStatus:429,model:'gemini-test',chainContext:{surface:'humor_project',stepIndex:2,stepCount:3,stepTitle:'Refine captions',phase:'provider_response',provider:'gemini'},createdAt:new Date().toISOString()}]};}
  else if(['/rest/v1/rpc/record_app_telemetry_v3','/rest/v1/rpc/record_app_telemetry_v4'].includes(path.pathname)){telemetryEvents.push(body);data=null;}
  else if(path.pathname==='/rest/v1/rpc/admin_link_mock_internet_meme_images'){
   mockImageRelinkCalls++;
   if(mockImageRelinkError){res.statusCode=404;data={code:mockImageRelinkError,message:'Function not found'};}
   else data=mockImageRelinkRows;
  }
  else if(path.pathname==='/rest/v1/rpc/get_prompt_chain_for_surface'){const chain=promptChains.find(item=>item.surface===body.p_surface);data={...chain,steps:body.p_include_disabled?chain.steps:chain.steps.filter((step:any)=>step.enabled)};}
  else if(path.pathname==='/rest/v1/rpc/save_caption_chain'){
   const chain=promptChains.find(chain=>chain.surface===body.p_surface);
   if(chain.revision!==body.p_revision){res.statusCode=409;data={code:'40001',message:'Changed'};}
   else{promptSaves++;promptChains=promptChains.map(chain=>chain.surface===body.p_surface?{...chain,name:body.p_name,description:body.p_description,revision:chain.revision+1,steps:body.p_steps.map((step:any,position:number)=>({...step,position}))}:chain);data=chain.id;}
  }
  else if(path.pathname==='/api/v1/catalog'){assert.match(String(req.headers.authorization),/^Bearer /);assert.ok(req.headers['x-prompt-chain-signature']);data={version:1,models:models.map(model=>({...model,configured:true,capabilities:{image_input:true,image_output:false,source:null}}))};}
  else if(path.pathname==='/api/v1/captions'){gatewayRequests.push(body);assert.ok(req.headers['x-prompt-chain-signature']);assert.equal(body.version,1);assert.equal(body.surface,'admin_panel');assert.equal(body.image.mime_type,'image/png');res.statusCode=503;data=gatewayFailure==='transport'?{version:1,error:'Studio temporarily unavailable'}:{version:1,error:'Could not load this link’s API key.',model:'gemini-primary',failed_step:{phase:'credentials',stepIndex:1,stepCount:1,stepPosition:1,stepTitle:'Second stage',provider:'gemini',includeImage:true}};}
  else if(path.pathname==='/api/v1/meme-keywords'){
   const signedRequest=new Request(`http://localhost${path.pathname}`,{method:'POST',headers:req.headers as Record<string,string>,body:text});
   assert.equal(verifyServiceRequest(signedRequest,text,'ab'.repeat(32)),'access');
   assert.equal(body.version,1);assert.equal(body.surface,'admin_panel');assert.equal(body.image.mime_type,'image/png');
   assert.deepEqual(Object.keys(body).sort(),['caption','image','surface','version']);
   classificationRequests.push(body);
   if(classificationFailure){res.statusCode=503;data={version:1,error:'Classifier unavailable'};}
   else data={version:1,keyword_ids:classificationIds};
  }
  else if(path.pathname==='/rest/v1/rpc/record_caption_chain_run'){responseWrites.push(body);data=null;}
  else if(path.pathname==='/rest/v1/ai_caption_chain_runs'){
   responseHistoryQuery=path;
   const selected=(path.searchParams.get('select') || '').split(',');
   let rows=responseRuns.filter(run=>(!path.searchParams.has('surface') || path.searchParams.get('surface')===`eq.${run.surface}`) && (!path.searchParams.has('status') || path.searchParams.get('status')===`eq.${run.status}`));
   if(path.searchParams.has('id'))rows=rows.filter(run=>path.searchParams.get('id')===`eq.${run.id}`);
   const total=rows.length;const offset=Number(path.searchParams.get('offset') || 0);rows=rows.slice(offset,offset+Number(path.searchParams.get('limit') || 20));
   res.setHeader('Content-Range',`${rows.length?`${offset}-${offset+rows.length-1}`:'*'}/${total}`);
   data=rows.map(run=>Object.fromEntries(Object.entries(run).filter(([key])=>selected.includes(key))));
  }
  else if(path.pathname==='/rest/v1/signup_domain_settings'){
   if(req.method==='PATCH'){restrictSignup=body.restrict_signup;domainMutations++;}
   data={restrict_signup:restrictSignup,updated_at:new Date().toISOString()};
  }
  else if(path.pathname==='/rest/v1/allowed_signup_domains'){
   const target=path.searchParams.get('id')?.replace(/^eq\./,'');
   if(req.method==='POST' || req.method==='PATCH'){
    if(signupDomains.some(row=>row.domain===body.domain && (req.method==='POST' || row.id!==target))){res.statusCode=409;data={code:'23505',message:'duplicate'};}
    else if(req.method==='POST'){domainMutations++;const row={id:'88888888-8888-4888-8888-888888888888',domain:body.domain,created_at:new Date().toISOString(),updated_at:new Date().toISOString()};signupDomains.push(row);data=row;res.statusCode=201;}
    else{const row=signupDomains.find(item=>item.id===target);if(row){domainMutations++;row.domain=body.domain;row.updated_at=new Date().toISOString();}data=row || null;}
   }else if(req.method==='DELETE'){data=signupDomains.filter(row=>row.id===target).map(row=>({id:row.id}));if((data as unknown[]).length)domainMutations++;signupDomains=signupDomains.filter(row=>row.id!==target);}
   else{const search=(path.searchParams.get('domain') || '').replace(/^ilike\.%/,'').replace(/%$/,'');let rows=signupDomains.filter(row=>!search || row.domain.includes(search));const total=rows.length,offset=Number(path.searchParams.get('offset') || 0);rows=rows.slice(offset,offset+Number(path.searchParams.get('limit') || 25));res.setHeader('Content-Range',`${rows.length?`${offset}-${offset+rows.length-1}`:'*'}/${total}`);data=rows;}
  }
  else if(path.pathname==='/rest/v1/whitelisted_signup_emails'){
   if(req.method==='GET') assert.equal(path.searchParams.get('order'),'email.asc');
   const target=path.searchParams.get('id')?.replace(/^eq\./,'');
   if(req.method==='POST' || req.method==='PATCH'){
    if(whitelistedEmails.some(row=>row.email===body.email && (req.method==='POST' || row.id!==target))){res.statusCode=409;data={code:'23505',message:'duplicate'};}
    else if(req.method==='POST'){emailMutations++;const row={id:'99999999-9999-4999-8999-999999999999',email:body.email,created_at:new Date().toISOString(),updated_at:new Date().toISOString()};whitelistedEmails.push(row);data=row;res.statusCode=201;}
    else{const row=whitelistedEmails.find(item=>item.id===target);if(row){emailMutations++;row.email=body.email;row.updated_at=new Date().toISOString();}data=row || null;}
   }else if(req.method==='DELETE'){data=whitelistedEmails.filter(row=>row.id===target).map(row=>({id:row.id}));if((data as unknown[]).length)emailMutations++;whitelistedEmails=whitelistedEmails.filter(row=>row.id!==target);}
   else{const search=(path.searchParams.get('email') || '').replace(/^ilike\.%/,'').replace(/%$/,'');let rows=whitelistedEmails.filter(row=>!search || row.email.includes(search));const total=rows.length,offset=Number(path.searchParams.get('offset') || 0);rows=rows.slice(offset,offset+Number(path.searchParams.get('limit') || 25));res.setHeader('Content-Range',`${rows.length?`${offset}-${offset+rows.length-1}`:'*'}/${total}`);data=rows;}
  }
  else if(path.pathname==='/rest/v1/rpc/admin_list_storage_images'){
   const rows=storedImages.filter(image=>image.bucket===body.p_bucket && image.name.toLowerCase().includes(body.p_search.toLowerCase()));
   data={images:rows.slice(body.p_offset,body.p_offset+24),total:rows.length,offset:body.p_offset,limit:24};
  }
  else if(path.pathname==='/rest/v1/rpc/admin_get_storage_image')data=storedImages.find(image=>image.id===body.p_id)??null;
  else if(path.pathname==='/rest/v1/rpc/get_saved_image')data=storedImages.find(image=>image.id===body.p_image_id)??null;
  else if(path.pathname==='/rest/v1/rpc/list_saved_images'){
   const rows=(pickerFixture??storedImages).filter(image=>image.bucket===body.p_bucket && image.id!==body.p_exclude_id);
   data={images:rows.slice(body.p_offset,body.p_offset+10),offset:body.p_offset,limit:10,hasMore:body.p_offset+10<rows.length};
  }
  else if(path.pathname==='/rest/v1/rpc/admin_relink_saved_image'){
   relinkCalls++;assert.equal(body.p_target_id,usedImageId);assert.equal(body.p_source_id,imageId);data={relinked:true,updated:2,captions:1,drafts:1,profiles:0,posts:0};
  }
  else if(path.pathname==='/rest/v1/rpc/admin_save_linked_draft' || path.pathname==='/rest/v1/rpc/admin_delete_linked_draft'){
   linkedDraftWrites.push({operation:path.pathname.endsWith('admin_save_linked_draft')?'save':'delete',...body});
   if(linkedDraftError){res.statusCode=400;data={code:linkedDraftError,message:'Private draft database failure'};}
   else data=path.pathname.endsWith('admin_save_linked_draft')?id:linkedDraftDeleted;
  }
  else if(path.pathname==='/rest/v1/rpc/admin_save_linked_caption' || path.pathname==='/rest/v1/rpc/admin_delete_linked_caption'){
   linkedCaptionWrites.push({operation:path.pathname.endsWith('admin_save_linked_caption')?'save':'delete',...body});
   if(linkedCaptionError){res.statusCode=400;data={code:linkedCaptionError,message:'Private caption database failure'};}
   else data=path.pathname.endsWith('admin_save_linked_caption')?id:linkedCaptionDeleted;
  }
  else if(path.pathname==='/rest/v1/rpc/admin_get_image_linked_records'){
   linkedRecordCalls++;
   if(linkedRecordsFailure){res.statusCode=500;data={code:'XX000',message:'Private database error'};}
   else if(!storedImages.some(image=>image.id===body.p_image_id))data=null;
   else{const records=body.p_image_id===usedImageId?linkedRecords:[];data={imageId:body.p_image_id,records:records.slice(body.p_offset,body.p_offset+20),total:records.length,offset:body.p_offset,limit:20};}
  }
  else if(path.pathname.startsWith('/storage/v1/object/list/')){
   const bucket=decodeURIComponent(path.pathname.slice('/storage/v1/object/list/'.length));
   const rows=storedImages.filter(image=>image.bucket===bucket && image.name.startsWith(`${body.prefix}/`)).sort((a,b)=>a.name.localeCompare(b.name));
   data=rows.slice(body.offset,body.offset+body.limit).map(image=>({id:image.id,name:image.name.slice(body.prefix.length+1),metadata:{size:image.size}}));
  }
  else if(path.pathname.startsWith('/storage/v1/object/sign/'))data={signedURL:'/object/sign/caption-images/safe.png?token=short-lived'};
  else if(storageObjectMatch && !storageObjectMatch[2] && req.method==='DELETE'){
   if(storageFailure){res.statusCode=500;data={message:'Failed',statusCode:'500'};}
   else if(emptyStorageDelete)data=[];
   else{data=storedImages.filter(image=>image.bucket===storageObjectMatch[1] && body.prefixes.includes(image.name)).map(image=>({name:image.name}));storedImages=storedImages.filter(image=>image.bucket!==storageObjectMatch[1] || !body.prefixes.includes(image.name));for(const name of body.prefixes)imageBodies.delete(`${storageObjectMatch[1]}/${name}`);imageWrites.push({method:'DELETE',path:body.prefixes[0],type:undefined});}
  }
  else if(storageObjectMatch?.[2]){
   const bucket=storageObjectMatch[1],name=storageObjectMatch[2];
   if(storageFailure){res.statusCode=500;data={message:'Failed',statusCode:'500'};}
   else if(req.method==='GET'){
    const bytes=imageBodies.get(`${bucket}/${name}`);assert.ok(bytes,'Only saved objects may be downloaded');assert.ok(path.searchParams.get('cacheNonce'));res.setHeader('Content-Type','image/png');res.end(bytes);return;
   }
   else if(req.method==='POST' && imageBodies.has(`${bucket}/${name}`)){res.statusCode=409;data={statusCode:'409',message:'The resource already exists'};}
   else{imageWrites.push({method:req.method!,path:name,type:req.headers['content-type']});
    imageBodies.set(`${bucket}/${name}`,raw);
    if(req.method==='POST')storedImages.push({id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',bucket,name,size:raw.length,mime:'image/png',references:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    else{const image=storedImages.find(image=>image.bucket===bucket && image.name===name);if(image){image.size=raw.length;image.updatedAt=new Date().toISOString();}}
    data={Id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',Key:`${bucket}/${name}`};}
  }
  else if(path.pathname==='/rest/v1/ai_generations')data=[];
  else if(path.pathname.startsWith('/storage/v1/object/caption-images/'))data={Key:path.pathname};
  else if(path.pathname==='/rest/v1/rpc/admin_save_generation'){mutations++;media.push({...body,id,title:body.p_caption,creatorId:body.p_user_id,prompt:body.p_situation,type:body.p_style,model:body.p_model,createdAt:new Date().toISOString(),status:'Published',creator:'Admin'});data=id;}
  else if(path.pathname==='/rest/v1/rpc/admin_create_image_generation_with_keywords'){
   keywordPublicationCalls.push(body);lastPublishedImagePath=body.p_image_path;
   const fingerprint=JSON.stringify([body.p_user_id,body.p_image_path,body.p_style,body.p_caption]);
   const existing=keywordPublications.get(fingerprint);
   if(existing)data=existing.id;
   else{
    mutations++;automaticKeywordWrites++;
    keywordPublications.set(fingerprint,{id,keywordIds:[...body.p_keyword_ids]});
    media.push({id,title:body.p_caption,creatorId:body.p_user_id,prompt:body.p_situation,type:body.p_style,model:body.p_model,createdAt:new Date().toISOString(),status:'Published',creator:'Admin'});data=id;
   }
  }
  else if(path.pathname==='/rest/v1/rpc/admin_delete_generation'){mutations++;media=[];data=true;}
  res.end(JSON.stringify(data));
 });
 mock.listen(0,'127.0.0.1');await once(mock,'listening');const address=mock.address() as {port:number};
 const portProbe=createServer();portProbe.listen(0,'127.0.0.1');await once(portProbe,'listening');const port=(portProbe.address() as {port:number}).port;await new Promise<void>((resolve,reject)=>portProbe.close(e=>e?reject(e):resolve()));
 const base=`http://127.0.0.1:${port}`;
 const callbackUrl=`https://127.0.0.1:${port}/auth/callback`;
 const deploymentHost='admin-deployment-owner.vercel.app';
 const deploymentOrigin=`https://${deploymentHost}`;
 const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{env:{...process.env,SUPABASE_URL:`http://127.0.0.1:${address.port}`,SUPABASE_PUBLISHABLE_KEY:'test-key',SUPABASE_CALLBACK_URL:callbackUrl,VERCEL_URL:deploymentHost,VERCEL_BRANCH_URL:'',GEMINI_API_KEY:'',GEMINI_MODEL:'',AI_MODEL_ENCRYPTION_KEY:'ab'.repeat(32),PROMPT_CHAIN_URL:`http://127.0.0.1:${address.port}`},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
 const jar=new Map<string,string>();
 const absorbCookies=(response:Response,cookieJar=jar)=>{
  for(const line of response.headers.getSetCookie()){
   const [pair,...attributes]=line.split(';');const split=pair.indexOf('=');
   if(split<1)continue;
   const name=pair.slice(0,split),value=pair.slice(split+1);
   if(attributes.some(attribute=>attribute.trim().toLowerCase()==='max-age=0'))cookieJar.delete(name);
   else cookieJar.set(name,value);
  }
 };
 const request=async(path:string,options:RequestInit={},cookieJar=jar)=>{
  const headers=new Headers(options.headers);
  if(!headers.has('cookie')&&cookieJar.size)headers.set('cookie',[...cookieJar].map(([name,value])=>`${name}=${value}`).join('; '));
  let response:Response;
  if(headers.has('host')){
   // fetch rewrites Host; raw HTTP exercises public hosts through the local test server.
   assert.ok(options.body===undefined || typeof options.body==='string');
   response=await new Promise<Response>((resolve,reject)=>{
    const outgoing=httpRequest(base+path,{method:options.method || 'GET',headers:Object.fromEntries(headers)},incoming=>{
     const chunks:Buffer[]=[];incoming.on('data',chunk=>chunks.push(Buffer.from(chunk)));incoming.on('error',reject);
     incoming.on('end',()=>{
      const responseHeaders=new Headers();for(let i=0;i<incoming.rawHeaders.length;i+=2)responseHeaders.append(incoming.rawHeaders[i],incoming.rawHeaders[i+1]);
      resolve(new Response(chunks.length?Buffer.concat(chunks):null,{status:incoming.statusCode!,headers:responseHeaders}));
     });
    });
    outgoing.on('error',reject);outgoing.end(options.body);
   });
  }else response=await fetch(base+path,{redirect:'manual',...options,headers});
  absorbCookies(response,cookieJar);
  return response;
 };
 try {
  let ready=false;for(let n=0;n<100;n++){if(child.exitCode!==null)throw Error(output);try{if((await request('/login')).status===200){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,output);
  const login=await request('/login');assert.match(await login.text(),/Continue with Google/);
  assert.equal((await request('/admin')).status,307);
  const responsePageRedirect=await request('/admin/prompts/responses');assert.equal(responsePageRedirect.status,307);const responseLogin=new URL(responsePageRedirect.headers.get('location')!,base);assert.equal(responseLogin.pathname,'/login');assert.equal(responseLogin.searchParams.get('next'),'/admin/prompts/responses');
  const responseLoginPage=await request(responseLogin.pathname+responseLogin.search);assert.match(await responseLoginPage.text(),/href="\/auth\/google\?next=%2Fadmin%2Fprompts%2Fresponses"/);
  assert.equal((await request('/api/unknown')).status,401);
  assert.equal((await request(`/api/source-memes/${id}/suggestions`,{method:'POST',body:'{}'})).status,401);
  assert.equal((await request(`/api/source-memes/${id}`,{method:'DELETE',body:'{}'})).status,401);
  assert.equal((await request(`/api/source-memes/${id}/restore`,{method:'POST',body:'{}'})).status,401);
  assert.equal((await request('/api/mock-internet-memes/relink-images',{method:'POST'})).status,401);
  assert.equal((await request('/api/keywords')).status,401);
  assert.equal((await request('/api/keyword-memes')).status,401);
  assert.equal((await request('/api/prompt-responses')).status,401);
  assert.equal((await request('/api/prompt-responses/'+id)).status,401);
  assert.equal((await request('/api/signup-domains')).status,401);
  assert.equal((await request('/api/whitelisted-emails')).status,401);
  for(const path of ['/api/images',`/api/images/${imageId}`,`/api/images/${imageId}/file`,`/api/images/${imageId}/links`,'/api/saved-images',`/api/saved-images/${imageId}/file`])assert.equal((await request(path)).status,401);
  const imagesRedirect=await request('/admin/images');assert.equal(imagesRedirect.status,307);assert.equal(new URL(imagesRedirect.headers.get('location')!,base).searchParams.get('next'),'/admin/images');
  const keywordsRedirect=await request('/admin/keywords');assert.equal(keywordsRedirect.status,307);assert.equal(new URL(keywordsRedirect.headers.get('location')!,base).searchParams.get('next'),'/admin/keywords');
  const emailPageRedirect=await request('/admin/whitelisted-emails');assert.equal(emailPageRedirect.status,307);assert.equal(new URL(emailPageRedirect.headers.get('location')!,base).searchParams.get('next'),'/admin/whitelisted-emails');
  assert.match((await request('/auth/callback?code=bad')).headers.get('location')!,/error=oauth/);
  async function startSignIn(next?:string){
   const start=await request('/auth/google'+(next?`?${new URLSearchParams({next})}`:''));
   const destination=start.headers.get('location')!;
   assert.equal(start.status,307,`OAuth start failed: ${destination}`);
   const location=new URL(destination);
   assert.equal(location.searchParams.get('provider'),'google',`OAuth redirected to ${location.href}`);
   const redirectTo=new URL(location.searchParams.get('redirect_to')!);
   assert.equal(redirectTo.origin+redirectTo.pathname,callbackUrl);
   const flowId=redirectTo.searchParams.get('sb_flow_id');
   assert.ok(flowId);
   assert.equal(location.searchParams.get('code_challenge_method'),'s256');
   assert.ok([...jar.keys()].some(name=>name.includes('code-verifier')));
   return {flowId,challenge:location.searchParams.get('code_challenge')!,next:redirectTo.searchParams.get('next')};
  }
  async function completeSignIn(flow:{flowId:string,challenge:string,next?:string|null},code:string){
   const callback=await request(`/auth/callback?code=${code}&sb_flow_id=${encodeURIComponent(flow.flowId)}${flow.next?`&${new URLSearchParams({next:flow.next})}`:''}`);
   return {callback,challenge:flow.challenge,code};
  }
  async function signIn(){
   return completeSignIn(await startSignIn(),`approved-${verifiers.size+1}`);
  }
  const firstFlow=await startSignIn();
  const secondFlow=await startSignIn();
  assert.notEqual(firstFlow.flowId,secondFlow.flowId);
  const {callback,challenge,code}=await completeSignIn(firstFlow,'approved-first');
  assert.equal(callback.status,307);assert.match(callback.headers.get('location')!,/\/admin$/);
  const {createHash}=await import('node:crypto');assert.equal(createHash('sha256').update(verifiers.get(code)!).digest('base64url'),challenge);
  const secondCallback=await completeSignIn(secondFlow,'approved-second');
  assert.equal(secondCallback.callback.status,307);assert.match(secondCallback.callback.headers.get('location')!,/\/admin$/);
  assert.equal(createHash('sha256').update(verifiers.get(secondCallback.code)!).digest('base64url'),secondCallback.challenge);
  assert.ok([...jar.keys()].some(name=>name.includes('auth-token')));
  assert.ok(jar.has('studio_admin_csrf'));
  const adminPage=await request('/admin');assert.equal(adminPage.status,200);assert.match(await adminPage.text(),/href="\/admin\/prompts\/responses"/);
  const directResponses=await request('/admin/prompts/responses');assert.equal(directResponses.status,200);const responsesHtml=await directResponses.text();assert.match(responsesHtml,/id="view-prompt-responses"/);assert.match(responsesHtml,/<section id="view-overview"[^>]*hidden/);assert.match(responsesHtml,/href="https:\/\/prompt-chain-chi\.vercel\.app\/"/);
  assert.equal((await request('/admin/prompts/responses')).status,200,'a reload stays on the real subpage route');
  const responseFlow=await startSignIn('/admin/prompts/responses');assert.equal(responseFlow.next,'/admin/prompts/responses');
  const concurrentHomeFlow=await startSignIn();assert.equal(concurrentHomeFlow.next,null);
  assert.match((await completeSignIn(concurrentHomeFlow,'approved-home-return')).callback.headers.get('location')!,/\/admin$/);
  assert.equal(new URL((await completeSignIn(responseFlow,'approved-response-return')).callback.headers.get('location')!).pathname,'/admin/prompts/responses');
  const badReturnFlow=await startSignIn('https://attacker.example');assert.equal(badReturnFlow.next,null);assert.match((await completeSignIn(badReturnFlow,'approved-safe-return')).callback.headers.get('location')!,/\/admin$/);
  const failedReturn=await request('/auth/callback?code=invalid&next=%2Fadmin%2Fprompts%2Fresponses');const failedLogin=new URL(failedReturn.headers.get('location')!);assert.equal(failedLogin.pathname,'/login');assert.equal(failedLogin.searchParams.get('next'),'/admin/prompts/responses');assert.equal(failedLogin.searchParams.get('error'),'oauth');
  const session=await (await request('/api/session')).json();assert.ok(session.csrfToken);assert.equal(session.profile.is_superadmin,true);assert.equal(session.profile.role,'admin');assert.equal(session.accessToken,undefined);
  const deploymentJar=new Map<string,string>();
  const deploymentStart=await request('/auth/google?next=%2Fadmin%2Fprompts%2Fresponses',{headers:{host:deploymentHost}},deploymentJar);
  assert.equal(deploymentStart.status,307);
  const deploymentAuthorize=new URL(deploymentStart.headers.get('location')!);
  const deploymentCallback=new URL(deploymentAuthorize.searchParams.get('redirect_to')!);
  assert.equal(deploymentCallback.origin,deploymentOrigin,'the PKCE callback must stay on the hostname that received the verifier cookie');
  assert.equal(deploymentCallback.pathname,'/auth/callback');assert.equal(deploymentCallback.searchParams.get('next'),'/admin/prompts/responses');
  deploymentCallback.searchParams.set('code','approved-deployment');
  const deploymentComplete=await request(deploymentCallback.pathname+deploymentCallback.search,{headers:{host:deploymentHost}},deploymentJar);
  assert.equal(deploymentComplete.status,307);assert.equal(new URL(deploymentComplete.headers.get('location')!).pathname,'/admin/prompts/responses');
  assert.equal(createHash('sha256').update(verifiers.get('approved-deployment')!).digest('base64url'),deploymentAuthorize.searchParams.get('code_challenge'));
  const deploymentSession=await (await request('/api/session',{headers:{host:deploymentHost}},deploymentJar)).json();assert.ok(deploymentSession.csrfToken);
  const deploymentHeaders={host:deploymentHost,origin:deploymentOrigin,'X-CSRF-Token':deploymentSession.csrfToken,'Content-Type':'application/json'};
  assert.equal((await request('/api/media',{method:'POST',headers:deploymentHeaders,body:'bad'},deploymentJar)).status,400,'same-host deployment requests pass CSRF checks before body validation');
  assert.equal((await request('/api/media',{method:'POST',headers:{...deploymentHeaders,origin:new URL(callbackUrl).origin},body:'bad'},deploymentJar)).status,403,'a trusted but different hostname is still cross-origin');
  assert.equal((await request('/api/media',{method:'POST',headers:{origin:deploymentOrigin,'X-CSRF-Token':session.csrfToken},body:'bad'})).status,403);
  assert.equal((await request('/api/logout',{method:'POST',headers:deploymentHeaders},deploymentJar)).status,200);
  assert.equal((await request('/api/session',{headers:{host:deploymentHost}},deploymentJar)).status,401);
  const untrustedStart=await request('/auth/google',{headers:{host:'attacker.example','x-forwarded-host':deploymentHost}},new Map<string,string>());
  assert.match(untrustedStart.headers.get('location')!,/error=oauth/);assert.equal(untrustedStart.headers.getSetCookie().length,0);
  const keywordPage=await request('/admin/keywords');assert.equal(keywordPage.status,200);assert.match(await keywordPage.text(),/id="view-keywords"/);
  const keywordList=await request('/api/keywords');assert.equal(keywordList.status,200);assert.equal((await keywordList.json()).keywords[0].name,'Academics');
  const keywordBody=JSON.stringify({name:'Academics',description:'Classes, studying, and exams.',active:true});
  assert.equal((await request('/api/keywords',{method:'POST',headers:{'Content-Type':'application/json'},body:keywordBody})).status,403);assert.equal(keywordMutations,0);
  assert.equal((await request('/api/keywords',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrfToken},body:keywordBody})).status,201);assert.equal(keywordMutations,1);
  const dashboardResponse=await request('/api/dashboard');assert.equal(dashboardResponse.status,200);const dashboard=await dashboardResponse.json();assert.equal(dashboard.users[0].joinedAt,'2026-10-01');assert.equal(dashboard.analytics.mediaCount,media.length);
  async function verifyOperationsReporting(){
  assert.equal((await request('/api/operations?window=invalid')).status,400);
  const telemetryCountBeforeOperations=telemetryEvents.length;
  const operationsResponse=await request('/api/operations?window=7d');assert.equal(operationsResponse.status,200);const operations=await operationsResponse.json();assert.equal(telemetryEvents.length,telemetryCountBeforeOperations);assert.equal(operations.coverage.legacySchema,true);assert.equal(operations.windowHours,168);assert.equal(operations.totals.p95Ms,25);assert.equal(operations.generations[0].model,'gemini-test');assert.equal(operations.generations[0].surfaceHint,'Combined apps');assert.equal(operations.generations[0].activity,'ai');assert.equal(operations.errors[0].provider_status,429);assert.equal(operations.chainFailures[0].context.stepTitle,'Refine captions');
  const requestPageResponse=await request('/api/operations/requests?window=7d&statusClass=4xx&method=SERVER_ACTION&route=comments.create&sortBy=http_status&sortDirection=asc&offset=50');assert.equal(requestPageResponse.status,200);const requestPage=await requestPageResponse.json();assert.equal(requestPage.total,51);assert.equal(requestPage.requests[0].httpStatus,200);assert.equal(requestPage.requests[0].chainContext.stepIndex,2);assert.equal(requestPage.requests[0].surface,'humor_project');assert.equal(requestPage.requests[0].activity,'ai');assert.equal(requestPage.requests[0].attribution,undefined);assert.equal(requestPage.requests[0].derived,undefined);assert.equal(requestPage.attributionSummary,undefined);assert.equal(requestPageArgs.p_window_hours,168);assert.equal(requestPageArgs.p_status_class,'4xx');assert.equal(requestPageArgs.p_method,'SERVER_ACTION');assert.equal(requestPageArgs.p_route,'comments.create');assert.equal(requestPageArgs.p_sort_by,'http_status');assert.equal(requestPageArgs.p_sort_direction,'asc');assert.equal(requestPageArgs.p_limit,50);assert.equal(requestPageArgs.p_offset,50);
  const requestPageCallsBeforeInvalid=requestPageCalls;assert.equal((await request('/api/operations/requests?statusClass=700')).status,400);assert.equal((await request('/api/operations/requests?offset=-1')).status,400);assert.equal(requestPageCalls,requestPageCallsBeforeInvalid);
  requestPageErrorCode='PGRST202';const missingRequestHistory=await request('/api/operations/requests');assert.equal(missingRequestHistory.status,503);assert.match((await missingRequestHistory.json()).error,/20261027194435_operations_request_history\.sql/);requestPageErrorCode=null;
  }
  await verifyOperationsReporting();
  const chainsResponse=await request('/api/prompt-chains');assert.equal(chainsResponse.status,200);const chains=await chainsResponse.json();assert.equal(chains.chains.length,2);assert.notEqual(chains.chains[0].surface,chains.chains[1].surface);
  const responseList=await request('/api/prompt-responses?surface=humor_project&status=completed');assert.equal(responseList.status,200);assert.equal(responseList.headers.get('cache-control'),'no-store');const responsePage=await responseList.json();assert.equal(responsePage.total,1);assert.equal(responsePage.runs[0].steps,undefined);assert.equal(responseHistoryQuery!.searchParams.get('surface'),'eq.humor_project');assert.equal(responseHistoryQuery!.searchParams.get('status'),'eq.completed');
  const studioResponses=await request('/api/prompt-responses?surface=prompt_studio');assert.equal(studioResponses.status,200);assert.equal(responseHistoryQuery!.searchParams.get('surface'),'eq.prompt_studio');
  const responseDetail=await request('/api/prompt-responses/'+id);assert.equal(responseDetail.status,200);assert.equal((await responseDetail.json()).run.steps[0].response,'Private visible model response');
  assert.equal((await request('/api/prompt-responses/99999999-9999-4999-8999-999999999999')).status,404);
  assert.equal((await request('/api/prompt-responses?surface=unknown')).status,400);assert.equal((await request('/api/prompt-responses?status=running')).status,400);assert.equal((await request('/api/prompt-responses?offset=-1')).status,400);
  const nextResponses=await (await request('/api/prompt-responses?offset=20')).json();assert.equal(nextResponses.runs.length,0);assert.equal(nextResponses.offset,20);
  const noCsrfHeaders={'Content-Type':'application/json'};
  assert.equal((await request('/api/media',{method:'POST',headers:noCsrfHeaders,body:'{}'})).status,403);assert.equal(mutations,0);
  const mutationHeaders={'Content-Type':'application/json','X-CSRF-Token':session.csrfToken,origin:new URL(callbackUrl).origin};
  const suggestionPath=`/api/source-memes/${id}/suggestions`;
  for(const [path,method] of [[`/api/source-memes/${id}`,'DELETE'],[`/api/source-memes/${id}/restore`,'POST']]){
   assert.equal((await request(path,{method,body:'{}'})).status,403);
   assert.equal((await request(path,{method,headers:{origin:new URL(callbackUrl).origin,'X-CSRF-Token':'wrong','Content-Type':'application/json'},body:'{}'})).status,403);
   assert.equal((await request(path,{method,headers:{origin:new URL(callbackUrl).origin,'X-CSRF-Token':session.csrfToken,'Content-Type':'application/json'},body:'{}'})).status,400);
  }
  assert.equal((await request(suggestionPath,{method:'POST',body:'{}'})).status,403);
  assert.equal((await request(suggestionPath,{method:'POST',headers:{...mutationHeaders,origin:'https://attacker.example'},body:'{}'})).status,403);
  assert.equal((await request(suggestionPath,{method:'POST',headers:mutationHeaders,body:'{}'})).status,400);
   const mockImageRelinkPath='/api/mock-internet-memes/relink-images';
   assert.equal((await request(mockImageRelinkPath,{method:'POST',headers:noCsrfHeaders})).status,403);
   assert.equal((await request(mockImageRelinkPath,{method:'POST',headers:{...mutationHeaders,origin:'https://attacker.example'}})).status,403);
   assert.equal(mockImageRelinkCalls,0);
   mockImageRelinkError='PGRST202';
   const missingMockImageRpc=await request(mockImageRelinkPath,{method:'POST',headers:mutationHeaders});
   assert.equal(missingMockImageRpc.status,503);assert.match((await missingMockImageRpc.json()).error,/20261201215809_admin_link_mock_internet_meme_images/);
   mockImageRelinkError=null;
   const mockImageRelinkResponse=await request(mockImageRelinkPath,{method:'POST',headers:mutationHeaders});
   assert.equal(mockImageRelinkResponse.status,200);assert.deepEqual(await mockImageRelinkResponse.json(),{updatedRows:24});assert.equal(mockImageRelinkCalls,2);
   mockImageRelinkRows=25;
   assert.equal((await request(mockImageRelinkPath,{method:'POST',headers:mutationHeaders})).status,502);
   mockImageRelinkRows=24;assert.equal(mockImageRelinkCalls,3);
  const imagesPage=await request('/admin/images');assert.equal(imagesPage.status,200);assert.match(await imagesPage.text(),/id="view-images"/);
  const imageListResponse=await request('/api/images');assert.equal(imageListResponse.status,200);assert.equal(imageListResponse.headers.get('cache-control'),'private, no-store');const imageList=await imageListResponse.json();assert.equal(imageList.total,2);assert.equal(imageList.images.find((image:any)=>image.id===imageId).description,null);assert.equal(imageList.images.find((image:any)=>image.id===usedImageId).description,'An image description from the shared cache.');
  assert.equal((await (await request('/api/images?q=published')).json()).images[0].id,usedImageId);
  assert.equal((await (await request('/api/images?offset=24')).json()).images.length,0);
  assert.equal((await request('/api/images?bucket=secret')).status,400);
  assert.equal((await request('/api/images?offset=-1')).status,400);
  const uuidMatch=await (await request(`/api/images?uuid=${imageId.toUpperCase()}`)).json();assert.equal(uuidMatch.images.length,1);assert.equal(uuidMatch.images[0].id,imageId);assert.equal(uuidMatch.hasMore,false);assert.match(uuidMatch.images[0].previewUrl,/^\/api\/saved-images\//);
  assert.equal((await (await request(`/api/images?uuid=${imageId}&exclude=${imageId}`)).json()).images.length,0);
  assert.equal((await (await request(`/api/images?uuid=${imageId}&bucket=profile-photos`)).json()).images.length,0);
  for(const query of ['uuid=bad','uuid=','uuid=../private',`uuid=${imageId}&exclude=bad`])assert.equal((await request(`/api/images?${query}`)).status,400);
  const filenameUuid='9afaa8ec-b973-41d6-b206-4addfa0df4ce', originalImages=[...storedImages];
  storedImages.push(...Array.from({length:13},(_,i)=>({...originalImages[0],id:`abababab-abab-4bab-8bab-${String(i).padStart(12,'0')}`,name:`owner-${i}/${filenameUuid}.jpg`})));
  const filenameFirst=await (await request(`/api/images?uuid=${filenameUuid}.JPG`)).json();assert.equal(filenameFirst.images.length,10);assert.equal(filenameFirst.hasMore,true);
  const filenameMore=await (await request(`/api/images?uuid=${filenameUuid}&offset=10`)).json();assert.equal(filenameMore.images.length,3);assert.equal(filenameMore.hasMore,false);assert.equal(filenameFirst.images.some((a:any)=>filenameMore.images.some((b:any)=>a.id===b.id)),false);
  storedImages=originalImages;
  pickerFixture=Array.from({length:13},(_,i)=>({...storedImages[0],id:`abababab-abab-4bab-8bab-${String(i).padStart(12,'0')}`}));
  const savedPage=await (await request('/api/saved-images')).json();assert.equal(savedPage.images.length,10);assert.equal(savedPage.hasMore,true);assert.match(savedPage.images[0].previewUrl,/^\/api\/saved-images\//);
  const moreSaved=await (await request('/api/saved-images?offset=10')).json();assert.equal(moreSaved.images.length,3);assert.equal(moreSaved.hasMore,false);pickerFixture=null;
  assert.equal((await request('/api/saved-images?offset=-1')).status,400);assert.equal((await request('/api/saved-images?bucket=secrets')).status,400);
  assert.equal((await request(`/api/saved-images/${imageId}/file`)).status,307);
  assert.equal((await request('/api/saved-images/99999999-9999-4999-8999-999999999999/file')).status,404);
  assert.equal((await (await request(`/api/images/${imageId}`)).json()).image.name,`${id}/unused.png`);
  const imageFileResponse=await request(`/api/images/${imageId}/file`);assert.equal(imageFileResponse.status,307);assert.equal(imageFileResponse.headers.get('cache-control'),'private, no-store');assert.match(imageFileResponse.headers.get('location')!,/short-lived/);
  const captionForm=()=>{const form=new FormData();form.set('caption',' An edited caption. ');form.set('style','wholesome');return form;};
  const linkedCaptionPath=`/api/images/${usedImageId}/captions`,captionHeaders={'X-CSRF-Token':session.csrfToken};
  const writesBeforeLinkedCaptions=imageWrites.length;
  assert.equal((await request(linkedCaptionPath,{method:'POST',body:captionForm()})).status,403);assert.equal(linkedCaptionWrites.length,0);
  assert.equal((await request(linkedCaptionPath,{method:'POST',headers:{...captionHeaders,origin:'https://attacker.example'},body:captionForm()})).status,403);
  assert.equal((await request(linkedCaptionPath,{method:'POST',headers:captionHeaders,body:captionForm()})).status,201);
  assert.deepEqual(linkedCaptionWrites.at(-1),{operation:'save',p_image_id:usedImageId,p_caption_id:null,p_caption:'An edited caption.',p_style:'wholesome',p_image_path:null});
  assert.equal((await request(`${linkedCaptionPath}/${id}`,{method:'PUT',headers:captionHeaders,body:captionForm()})).status,200);assert.equal(linkedCaptionWrites.at(-1).p_caption_id,id);
  const moveCaption=captionForm();moveCaption.set('savedImageId',imageId);
  const movedCaption=await request(`${linkedCaptionPath}/${id}`,{method:'PUT',headers:captionHeaders,body:moveCaption});assert.equal(movedCaption.status,200);assert.equal((await movedCaption.json()).imageChanged,true);assert.equal(linkedCaptionWrites.at(-1).p_image_path,`${id}/unused.png`);assert.equal(imageWrites.length,writesBeforeLinkedCaptions);
  for(const [field,value] of [['caption',''],['caption','x'.repeat(281)],['style','mixed'],['savedImageId','../private']]){const form=captionForm();form.set(field,value);assert.equal((await request(`${linkedCaptionPath}/${id}`,{method:'PUT',headers:captionHeaders,body:form})).status,400);}
  const uploadCaption=captionForm();uploadCaption.set('image',new Blob([new Uint8Array(imageBodies.get(`caption-images/${id}/published.png`)!)],{type:'image/png'}),'caption.png');
  assert.equal((await request(`${linkedCaptionPath}/${id}`,{method:'PUT',headers:captionHeaders,body:uploadCaption})).status,200);assert.equal(linkedCaptionWrites.at(-1).p_image_path,`${id}/published.png`);assert.equal(imageWrites.length,writesBeforeLinkedCaptions,'duplicate caption upload reuses saved bytes');
  linkedCaptionError='P0002';const staleCaption=await request(`${linkedCaptionPath}/${id}`,{method:'PUT',headers:captionHeaders,body:captionForm()});assert.equal(staleCaption.status,404);assert.doesNotMatch(await staleCaption.text(),/Private caption/);
  linkedCaptionError='22023';assert.equal((await request(`${linkedCaptionPath}/${id}`,{method:'PUT',headers:captionHeaders,body:captionForm()})).status,400);linkedCaptionError=null;
  assert.equal((await request(`${linkedCaptionPath}/${id}`,{method:'DELETE',headers:captionHeaders})).status,200);assert.equal(linkedCaptionWrites.at(-1).operation,'delete');
  linkedCaptionDeleted=false;assert.equal((await request(`${linkedCaptionPath}/${id}`,{method:'DELETE',headers:captionHeaders})).status,404);linkedCaptionDeleted=true;
  assert.equal((await request(linkedCaptionPath,{method:'DELETE',headers:captionHeaders})).status,405);
  const draftChoices=Array.from({length:9},(_,i)=>`Draft option ${i+1}`),draftForm=()=>{const form=new FormData();form.set('captions',JSON.stringify(draftChoices));form.set('style','mixed');return form;};
  const linkedDraftPath=`/api/images/${usedImageId}/drafts`,draftId='dddddddd-dddd-4ddd-8ddd-dddddddddddd',draftWritesBefore=imageWrites.length;
  assert.equal((await request(linkedDraftPath,{method:'POST',body:draftForm()})).status,403);assert.equal(linkedDraftWrites.length,0);
  assert.equal((await request(linkedDraftPath,{method:'POST',headers:{...captionHeaders,origin:'https://attacker.example'},body:draftForm()})).status,403);
  assert.equal((await request(linkedDraftPath,{method:'POST',headers:captionHeaders,body:draftForm()})).status,201);
  assert.deepEqual(linkedDraftWrites.at(-1),{operation:'save',p_image_id:usedImageId,p_draft_id:null,p_captions:draftChoices,p_style:'mixed',p_image_path:null});
  const editDraft=draftForm();editDraft.set('publishedGenerationId',imageId);editDraft.set('selectedIndex','0');editDraft.set('creatorId',imageId);
  assert.equal((await request(`${linkedDraftPath}/${draftId}`,{method:'PUT',headers:captionHeaders,body:editDraft})).status,200);assert.equal(linkedDraftWrites.at(-1).p_draft_id,draftId);assert.equal(Object.hasOwn(linkedDraftWrites.at(-1),'p_user_id'),false);assert.equal(Object.hasOwn(linkedDraftWrites.at(-1),'p_published_generation_id'),false);
  const moveDraft=draftForm();moveDraft.set('savedImageId',imageId);
  const movedDraft=await request(`${linkedDraftPath}/${draftId}`,{method:'PUT',headers:captionHeaders,body:moveDraft});assert.equal(movedDraft.status,200);assert.equal((await movedDraft.json()).imageChanged,true);assert.equal(linkedDraftWrites.at(-1).p_image_path,`${id}/unused.png`);assert.equal(imageWrites.length,draftWritesBefore);
  const uploadDraft=draftForm();uploadDraft.set('image',new Blob([new Uint8Array(imageBodies.get(`caption-images/${id}/published.png`)!)],{type:'image/png'}),'draft.png');
  assert.equal((await request(`${linkedDraftPath}/${draftId}`,{method:'PUT',headers:captionHeaders,body:uploadDraft})).status,200);assert.equal(linkedDraftWrites.at(-1).p_image_path,`${id}/published.png`);assert.equal(imageWrites.length,draftWritesBefore);
  for(const [field,value] of [['captions','bad-json'],['captions','[]'],['captions',JSON.stringify([...draftChoices.slice(0,8),draftChoices[0]])],['style','dry'],['savedImageId','bad-id']]){const form=draftForm();form.set(field,value);assert.equal((await request(`${linkedDraftPath}/${draftId}`,{method:'PUT',headers:captionHeaders,body:form})).status,400);}
  for(const [code,status] of [['P0002',404],['22023',400],['P0001',429],['42501',403],['XX000',502]] as const){linkedDraftError=code;const response=await request(`${linkedDraftPath}/${draftId}`,{method:'PUT',headers:captionHeaders,body:draftForm()});assert.equal(response.status,status);assert.doesNotMatch(await response.text(),/Private draft/);}linkedDraftError=null;
  assert.equal((await request(`${linkedDraftPath}/${draftId}`,{method:'DELETE',headers:captionHeaders})).status,200);assert.equal(linkedDraftWrites.at(-1).operation,'delete');
  linkedDraftDeleted=false;assert.equal((await request(`${linkedDraftPath}/${draftId}`,{method:'DELETE',headers:captionHeaders})).status,404);linkedDraftDeleted=true;
  assert.equal((await request(linkedDraftPath,{method:'DELETE',headers:captionHeaders})).status,405);
  assert.equal((await request('/api/images/not-an-id/file')).status,404);
  assert.equal((await request('/api/images/99999999-9999-4999-8999-999999999999')).status,404);
  const linkedResponse=await request(`/api/images/${usedImageId}/links`);assert.equal(linkedResponse.status,200);assert.equal(linkedResponse.headers.get('cache-control'),'private, no-store');assert.ok(linkedResponse.headers.get('vary')?.split(/, */).includes('Cookie'));const linkedPage=await linkedResponse.json();assert.equal(linkedPage.total,2);assert.equal(linkedPage.records[0].content,'The post linked to this photo.');assert.equal(linkedPage.records[1].status,'Unpublished draft');assert.equal(linkedPage.records[1].captions[0],'Private draft option one');
  const nextLinks=await (await request(`/api/images/${usedImageId}/links?offset=20`)).json();assert.equal(nextLinks.offset,20);assert.equal(nextLinks.records.length,0);assert.equal(nextLinks.total,2);
  assert.equal((await (await request(`/api/images/${imageId}/links`)).json()).total,0);
  assert.equal((await request('/api/images/99999999-9999-4999-8999-999999999999/links')).status,404);
  const callsBeforeInvalid=linkedRecordCalls;for(const offset of ['-1','01','1.5','1000001'])assert.equal((await request(`/api/images/${usedImageId}/links?offset=${offset}`)).status,400);assert.equal((await request('/api/images/not-an-id/links')).status,404);assert.equal(linkedRecordCalls,callsBeforeInvalid);
  linkedRecordsFailure=true;const failedLinks=await request(`/api/images/${usedImageId}/links`);assert.equal(failedLinks.status,502);assert.doesNotMatch(await failedLinks.text(),/Private database error/);linkedRecordsFailure=false;
  const imageHeaders={'X-CSRF-Token':session.csrfToken,origin:new URL(callbackUrl).origin};
  function libraryUpload(bucket='caption-images',type='image/png',bytes=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0])){const form=new FormData();form.set('bucket',bucket);form.set('image',new Blob([bytes],{type}),'../../untrusted-name.png');return form;}
  for(const [path,method] of [['/api/images','POST'],[`/api/images/${imageId}`,'PUT'],[`/api/images/${imageId}`,'DELETE']]){
   assert.equal((await request(path,{method})).status,403);
   assert.equal((await request(path,{method,headers:{...imageHeaders,origin:'https://attacker.example'}})).status,403);
  }
  assert.equal(imageWrites.length,0);
  assert.equal((await request('/api/images',{method:'POST',headers:imageHeaders,body:libraryUpload('private-secrets')})).status,400);
  assert.equal((await request('/api/images',{method:'POST',headers:imageHeaders,body:libraryUpload('caption-images','image/svg+xml')})).status,400);
  assert.equal((await request('/api/images',{method:'POST',headers:imageHeaders,body:libraryUpload('caption-images','image/png',new Uint8Array(12))})).status,400);
  assert.equal((await request('/api/images',{method:'POST',headers:imageHeaders,body:libraryUpload('caption-images','image/png',new Uint8Array(3*1024*1024+1))})).status,413);
  assert.equal((await request('/api/images',{method:'POST',headers:mutationHeaders,body:'{}'})).status,400);
  const uploadedImage=await request('/api/images',{method:'POST',headers:imageHeaders,body:libraryUpload()});assert.equal(uploadedImage.status,201);assert.match((await uploadedImage.json()).name,new RegExp(`^${id}/[0-9a-f-]+\\.png$`));assert.equal(imageWrites.at(-1)?.method,'POST');assert.equal(imageWrites.at(-1)?.type,'image/png');
  const writesBeforeDuplicate=imageWrites.length;
  const duplicateUpload=await request('/api/images',{method:'POST',headers:imageHeaders,body:libraryUpload()});assert.equal(duplicateUpload.status,200);assert.equal((await duplicateUpload.json()).reused,true);assert.equal(imageWrites.length,writesBeforeDuplicate);
  assert.equal((await request(`/api/images/${imageId}`,{method:'PUT',headers:imageHeaders,body:libraryUpload()})).status,409,'replacements cannot duplicate a different saved image');assert.equal(imageWrites.length,writesBeforeDuplicate);
  const replacementBytes=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,3]),usedReplacementBytes=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,4]);
  const replacement=await request(`/api/images/${imageId}`,{method:'PUT',headers:imageHeaders,body:libraryUpload('caption-images','image/png',replacementBytes)});assert.equal(replacement.status,200);assert.equal(imageWrites.at(-1)?.method,'PUT');assert.equal(imageWrites.at(-1)?.path,`${id}/unused.png`);
  const writesBeforeNoop=imageWrites.length;const sameReplacement=await request(`/api/images/${imageId}`,{method:'PUT',headers:imageHeaders,body:libraryUpload('caption-images','image/png',replacementBytes)});assert.equal(sameReplacement.status,200);assert.equal((await sameReplacement.json()).reused,true);assert.equal(imageWrites.length,writesBeforeNoop);
  assert.equal((await request(`/api/images/${usedImageId}`,{method:'PUT',headers:imageHeaders,body:libraryUpload('caption-images','image/png',usedReplacementBytes)})).status,200,'replacing a linked image preserves its path');assert.equal(imageWrites.at(-1)?.path,`${id}/published.png`);
  assert.equal((await request(`/api/images/${imageId}`,{method:'PUT',headers:imageHeaders,body:libraryUpload('caption-images','image/jpeg',new Uint8Array([255,216,255,0,0,0,0,0,0,0,0,0]))})).status,400);
  const writesBeforeUsedDelete=imageWrites.length;assert.equal((await request(`/api/images/${usedImageId}`,{method:'DELETE',headers:imageHeaders})).status,409);assert.equal(imageWrites.length,writesBeforeUsedDelete);
  storageFailure=true;assert.equal((await request(`/api/images/${imageId}`,{method:'PUT',headers:imageHeaders,body:libraryUpload()})).status,502);assert.equal((await request(`/api/images/${imageId}`,{method:'DELETE',headers:imageHeaders})).status,502);storageFailure=false;
  emptyStorageDelete=true;assert.equal((await request(`/api/images/${imageId}`,{method:'DELETE',headers:imageHeaders})).status,409);emptyStorageDelete=false;
  const writesBeforeRelink=imageWrites.length;
  assert.equal((await request(`/api/images/${usedImageId}`,{method:'PUT',headers:noCsrfHeaders,body:JSON.stringify({sourceImageId:imageId})})).status,403);
  assert.equal((await request(`/api/images/${usedImageId}`,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({sourceImageId:'invalid'})})).status,400);
  assert.equal((await request(`/api/images/${usedImageId}`,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({sourceImageId:'99999999-9999-4999-8999-999999999999'})})).status,404);
  assert.equal(relinkCalls,0);
  const relink=await request(`/api/images/${usedImageId}`,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({sourceImageId:imageId})});assert.equal(relink.status,200);const relinkResult=await relink.json();assert.equal(relinkResult.relinked,true);assert.equal(relinkResult.updated,2);assert.equal(relinkResult.name,`${id}/unused.png`);assert.equal(relinkCalls,1);assert.equal(imageWrites.length,writesBeforeRelink,'existing-image replacement does not copy storage bytes');
  assert.equal((await request(`/api/images/${imageId}`,{method:'DELETE',headers:imageHeaders})).status,200);assert.equal(imageWrites.at(-1)?.method,'DELETE');
  assert.equal((await request(`/api/images/${imageId}`,{method:'DELETE',headers:imageHeaders})).status,404);
  assert.equal((await request('/api/images/cccccccc-cccc-4ccc-8ccc-cccccccccccc',{method:'DELETE',headers:imageHeaders})).status,200);
  for(const bucket of ['profile-photos','profile pictures']){
   assert.equal((await request('/api/images',{method:'POST',headers:imageHeaders,body:libraryUpload(bucket)})).status,201);
   const bucketImages=await (await request(`/api/images?${new URLSearchParams({bucket})}`)).json();assert.equal(bucketImages.total,1);assert.equal(bucketImages.images[0].bucket,bucket);
   assert.equal((await request(`/api/images/${usedImageId}`,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({sourceImageId:bucketImages.images[0].id})})).status,400);assert.equal(relinkCalls,1);
   assert.equal((await request(`/api/images/${bucketImages.images[0].id}`,{method:'PUT',headers:imageHeaders,body:libraryUpload(bucket,'image/png',replacementBytes)})).status,200);
   assert.equal((await request(`/api/images/${bucketImages.images[0].id}`,{method:'DELETE',headers:imageHeaders})).status,200);
  }
  const signupDomainsPage=await request('/admin/signup-domains');assert.equal(signupDomainsPage.status,200);assert.match(await signupDomainsPage.text(),/id="view-signup-domains"/);
  const domainList=await request('/api/signup-domains');assert.equal(domainList.status,200);assert.equal(domainList.headers.get('cache-control'),'no-store');const domainData=await domainList.json();assert.equal(domainData.total,1);assert.equal(domainData.domains[0].domain,'columbia.edu');assert.equal(domainData.restrictSignup,false);
  assert.equal((await request('/api/signup-domains?offset=-1')).status,400);
  assert.equal((await (await request('/api/signup-domains?q=missing')).json()).total,0);assert.equal((await (await request('/api/signup-domains?offset=25')).json()).domains.length,0);
  assert.equal((await request('/api/signup-domains',{method:'POST',headers:noCsrfHeaders,body:JSON.stringify({domain:'school.edu'})})).status,403);
  assert.equal((await request('/api/signup-domains',{method:'POST',headers:{...mutationHeaders,origin:'https://attacker.example'},body:JSON.stringify({domain:'school.edu'})})).status,403);
  assert.equal(domainMutations,0);
  assert.equal((await request('/api/signup-domains',{method:'POST',headers:mutationHeaders,body:JSON.stringify({domain:'https://school.edu'})})).status,400);
  assert.equal((await request('/api/signup-domains',{method:'POST',headers:mutationHeaders,body:'invalid'})).status,400);
  assert.equal((await request('/api/signup-domains',{method:'POST',headers:mutationHeaders,body:JSON.stringify({domain:'x'.repeat(1200)})})).status,413);
  const createdDomain=await request('/api/signup-domains',{method:'POST',headers:mutationHeaders,body:JSON.stringify({domain:' @SCHOOL.EDU '})});assert.equal(createdDomain.status,201);const domainRecord=(await createdDomain.json()).domain;assert.equal(domainRecord.domain,'school.edu');
  assert.equal((await request('/api/signup-domains',{method:'POST',headers:mutationHeaders,body:JSON.stringify({domain:'SCHOOL.EDU'})})).status,409);
  const editedDomain=await request('/api/signup-domains/'+domainRecord.id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({domain:'new.school.edu'})});assert.equal(editedDomain.status,200);assert.equal((await editedDomain.json()).domain.domain,'new.school.edu');
  assert.equal((await request('/api/signup-domains/'+domainRecord.id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({domain:'columbia.edu'})})).status,409);
  assert.equal((await request('/api/signup-domain-policy',{method:'PUT',headers:noCsrfHeaders,body:JSON.stringify({restrictSignup:true})})).status,403);
  assert.equal((await request('/api/signup-domain-policy',{method:'PUT',headers:mutationHeaders,body:JSON.stringify({restrictSignup:'false'})})).status,400);
  const enabledPolicy=await request('/api/signup-domain-policy',{method:'PUT',headers:mutationHeaders,body:JSON.stringify({restrictSignup:true})});assert.equal(enabledPolicy.status,200);assert.equal((await enabledPolicy.json()).restrictSignup,true);
  assert.equal((await (await request('/api/signup-domains')).json()).restrictSignup,true);
  assert.equal((await request('/api/signup-domains/'+domainRecord.id,{method:'DELETE',headers:mutationHeaders})).status,200);
  assert.equal((await request('/api/signup-domains/'+domainRecord.id,{method:'DELETE',headers:mutationHeaders})).status,404);
  assert.equal((await request('/api/signup-domains/'+domainRecord.id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({domain:'missing.edu'})})).status,404);
  assert.equal((await request('/api/signup-domain-policy',{method:'PUT',headers:mutationHeaders,body:JSON.stringify({restrictSignup:false})})).status,200);
  assert.equal(domainMutations,5);
  const whitelistPage=await request('/admin/whitelisted-emails');assert.equal(whitelistPage.status,200);assert.match(await whitelistPage.text(),/id="view-whitelisted-emails"/);
  const emailList=await request('/api/whitelisted-emails');assert.equal(emailList.status,200);assert.equal(emailList.headers.get('cache-control'),'no-store');const emailData=await emailList.json();assert.equal(emailData.total,1);assert.equal(emailData.emails[0].email,'invited@outside.test');assert.equal(emailData.restrictSignup,false);
  assert.equal((await (await request('/api/whitelisted-emails?q=missing')).json()).total,0);assert.equal((await (await request('/api/whitelisted-emails?offset=25')).json()).emails.length,0);assert.equal((await request('/api/whitelisted-emails?offset=-1')).status,400);
  assert.equal((await request('/api/whitelisted-emails',{method:'POST',headers:noCsrfHeaders,body:JSON.stringify({email:'person@example.edu'})})).status,403);
  assert.equal((await request('/api/whitelisted-emails',{method:'POST',headers:{...mutationHeaders,origin:'https://attacker.example'},body:JSON.stringify({email:'person@example.edu'})})).status,403);assert.equal(emailMutations,0);
  assert.equal((await request('/api/whitelisted-emails',{method:'POST',headers:mutationHeaders,body:JSON.stringify({email:'*@example.edu'})})).status,400);
  assert.equal((await request('/api/whitelisted-emails',{method:'POST',headers:mutationHeaders,body:JSON.stringify({email:'x'.repeat(1200)})})).status,413);
  const newEmailResponse=await request('/api/whitelisted-emails',{method:'POST',headers:mutationHeaders,body:JSON.stringify({email:' PERSON.Name+tag@Example.EDU '})});assert.equal(newEmailResponse.status,201);const emailEntry=(await newEmailResponse.json()).email;assert.equal(emailEntry.email,'person.name+tag@example.edu');
  assert.equal((await request('/api/whitelisted-emails',{method:'POST',headers:mutationHeaders,body:JSON.stringify({email:'PERSON.NAME+TAG@EXAMPLE.EDU'})})).status,409);
  const editEmail=await request('/api/whitelisted-emails/'+emailEntry.id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({email:'renamed@example.edu'})});assert.equal(editEmail.status,200);assert.equal((await editEmail.json()).email.email,'renamed@example.edu');
  assert.equal((await request('/api/whitelisted-emails/'+emailEntry.id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({email:'invited@outside.test'})})).status,409);
  assert.equal((await request('/api/whitelisted-emails/'+emailEntry.id,{method:'DELETE',headers:mutationHeaders})).status,200);
  assert.equal((await request('/api/whitelisted-emails/'+emailEntry.id,{method:'DELETE',headers:mutationHeaders})).status,404);
  assert.equal((await request('/api/whitelisted-emails/'+emailEntry.id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({email:'missing@example.edu'})})).status,404);assert.equal(emailMutations,3);
  const catalog=await (await request('/api/models')).json();assert.equal(catalog.models[0].model_id,'gemini-primary');assert.equal(catalog.defaults.admin_panel,model_id);
  const modelBody=JSON.stringify({name:'Alternate',model_id:'gemini-alternate'});
  assert.equal((await request('/api/models',{method:'POST',body:modelBody,headers:noCsrfHeaders})).status,403);
  assert.equal((await request('/api/models',{method:'POST',body:modelBody,headers:{...mutationHeaders,origin:'https://attacker.example'}})).status,403);
  assert.equal((await request('/api/models',{method:'POST',body:'bad',headers:mutationHeaders})).status,400);
  assert.equal((await request('/api/models',{method:'POST',body:JSON.stringify({name:'Invalid',model_id:'https://example.com'}),headers:mutationHeaders})).status,400);
  assert.equal((await request('/api/models',{method:'POST',body:modelBody,headers:mutationHeaders})).status,201);
  assert.equal((await request('/api/models',{method:'POST',body:modelBody,headers:mutationHeaders})).status,409);
  const keyBody=JSON.stringify({api_key:'test-new-provider-key'});
  assert.equal((await request('/api/models/'+extraModelId,{method:'PUT',headers:noCsrfHeaders,body:keyBody})).status,403);
  assert.equal((await request('/api/models/'+extraModelId,{method:'PUT',headers:mutationHeaders,body:keyBody})).status,200);
  assert.ok(models.find(model=>model.id===extraModelId).encrypted_api_key.startsWith('v1.'));
  assert.doesNotMatch(models.find(model=>model.id===extraModelId).encrypted_api_key,/test-new-provider-key/);
  const publicCatalog=JSON.stringify(await (await request('/api/models')).json());
  assert.doesNotMatch(publicCatalog,/test-new-provider-key|encrypted_api_key/);
  assert.equal((await request('/api/models/'+extraModelId,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({api_key:''})})).status,200);
  assert.equal(models.find(model=>model.id===extraModelId).encrypted_api_key,null);
  const openaiResponse=await request('/api/models',{method:'POST',headers:mutationHeaders,body:JSON.stringify({name:'OpenAI test',provider:'openai',model_id:'test-vision-model',api_key:'test-openai-key'})});
  assert.equal(openaiResponse.status,201);const openaiBody=await openaiResponse.json();
  assert.equal(openaiBody.model.provider,'openai');assert.equal(openaiBody.model.has_api_key,true);assert.equal(openaiBody.model.encrypted_api_key,undefined);assert.equal(openaiBody.model.api_key,undefined);
  assert.equal((await request('/api/models/'+openaiBody.model.id,{method:'DELETE',headers:mutationHeaders})).status,200);
  // Restore the alternate ID after the successful second provider insert.
  extraModelId=models.find(model=>model.model_id==='gemini-alternate').id;
  assert.equal((await request('/api/models',{method:'POST',headers:mutationHeaders,body:JSON.stringify({name:'Custom',provider:'openai_compatible',model_id:'vision-model',api_base_url:'https://127.0.0.1/v1',api_key:'test-key'})})).status,400);
  assert.equal((await request('/api/models',{method:'POST',headers:mutationHeaders,body:JSON.stringify({name:'Custom',provider:'openai_compatible',model_id:'vision-model',api_base_url:'https://api.example.org/v1'})})).status,400);
  assert.equal((await request('/api/models/'+model_id,{method:'DELETE',headers:mutationHeaders})).status,409);
  assert.equal((await request('/api/models/defaults',{method:'PUT',headers:mutationHeaders,body:JSON.stringify({surface:'invalid',model_id:extraModelId})})).status,400);
  assert.equal((await request('/api/models/defaults',{method:'PUT',headers:mutationHeaders,body:JSON.stringify({surface:'humor_project',model_id:id})})).status,409);
  assert.equal((await request('/api/models/defaults',{method:'PUT',headers:mutationHeaders,body:JSON.stringify({surface:'humor_project',model_id:extraModelId})})).status,200);
  const updatedCatalog=await (await request('/api/models')).json();assert.equal(updatedCatalog.defaults.humor_project,extraModelId);assert.equal(updatedCatalog.defaults.admin_panel,model_id);
  assert.equal((await request('/api/models/'+extraModelId,{method:'DELETE',headers:mutationHeaders})).status,409);
  assert.equal((await request('/api/models/defaults',{method:'PUT',headers:mutationHeaders,body:JSON.stringify({surface:'humor_project',model_id:model_id})})).status,200);
  assert.equal((await request('/api/models/'+extraModelId,{method:'DELETE',headers:mutationHeaders})).status,200);
  assert.equal((await request('/api/models/'+extraModelId,{method:'DELETE',headers:mutationHeaders})).status,404);
  const invalidChain={surface:'admin_panel',steps:[{title:'Disabled',prompt:'Do not run.',enabled:false}]};
  assert.equal((await request('/api/prompt-chains',{method:'PUT',headers:mutationHeaders,body:JSON.stringify(invalidChain)})).status,400);assert.equal(promptSaves,0);
  const combinedChain={surface:'admin_panel',executionMode:'combined',steps:[{title:'Single request',prompt:'Generate captions.',enabled:true}]};
  assert.equal((await request('/api/prompt-chains',{method:'PUT',headers:mutationHeaders,body:JSON.stringify(combinedChain)})).status,400);assert.equal(promptSaves,0);
  const saveChain={surface:'admin_panel',id:'88888888-8888-4888-8888-888888888888',revision:1,name:'Admin captions',description:'Updated',steps:[{id:'55555555-5555-4555-8555-555555555555',title:'Second stage',prompt:'Write {{style}} captions.',enabled:true,model_id,model:'gemini-primary',include_image:true,output_type:'text'},{id:'66666666-6666-4666-8666-666666666666',title:'First stage',prompt:'Find the joke.',enabled:false,model_id,model:'gemini-primary',include_image:false,output_type:'text'}]};
  const noPhotoChain={...saveChain,steps:saveChain.steps.map(step=>({...step,include_image:false}))};
  assert.equal((await request('/api/prompt-chains',{method:'PUT',headers:mutationHeaders,body:JSON.stringify(noPhotoChain)})).status,400);
  const noModelChain={...saveChain,steps:saveChain.steps.map(step=>({...step,model_id:null}))};
  assert.equal((await request('/api/prompt-chains',{method:'PUT',headers:mutationHeaders,body:JSON.stringify(noModelChain)})).status,400);
  assert.equal((await request('/api/prompt-chains',{method:'PUT',headers:noCsrfHeaders,body:JSON.stringify(saveChain)})).status,403);
  assert.equal((await request('/api/prompt-chains',{method:'PUT',headers:mutationHeaders,body:JSON.stringify(saveChain)})).status,200);assert.equal(promptSaves,1);
  const savedChains=await (await request('/api/prompt-chains')).json();const savedAdminChain=savedChains.chains.find((chain:any)=>chain.surface==='admin_panel');
  assert.equal(savedAdminChain.revision,2);assert.equal(savedAdminChain.steps[0].id,saveChain.steps[0].id);assert.equal(savedAdminChain.steps[0].title,'Second stage');assert.equal(savedAdminChain.steps[1].enabled,false);assert.equal(savedAdminChain.steps[0].model_id,model_id);assert.equal(savedAdminChain.steps[1].include_image,false);
  assert.equal((await request('/api/media',{method:'POST',headers:{...mutationHeaders,origin:'https://attacker.example'},body:'{}'})).status,403);
  assert.equal((await request('/api/media',{method:'POST',headers:mutationHeaders,body:'bad'})).status,400);
  const imageBytes=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]);
  const generationForm=new FormData();generationForm.set('image',new Blob([imageBytes],{type:'image/png'}),'test.png');
  const generationResponse=await request('/api/captions',{method:'POST',headers:{'X-CSRF-Token':session.csrfToken},body:generationForm});assert.equal(generationResponse.status,503);assert.equal(telemetryEvents.at(-1).p_route,'caption.generate');assert.equal(telemetryEvents.at(-1).p_method,'POST');assert.equal(telemetryEvents.at(-1).p_http_status,503);assert.equal(telemetryEvents.at(-1).p_success,false);assert.equal(telemetryEvents.at(-1).p_chain_context.phase,'credentials');assert.equal(telemetryEvents.at(-1).p_chain_context.stepIndex,1);assert.equal(telemetryEvents.at(-1).p_error_category,'chain_credentials_error');assert.equal(telemetryEvents.at(-1).p_model,'gemini-primary');
  gatewayFailure='transport';
  const transportFailure=await request('/api/captions',{method:'POST',headers:{'X-CSRF-Token':session.csrfToken},body:generationForm});
  assert.equal(transportFailure.status,502);assert.equal(telemetryEvents.at(-1).p_error_category,'prompt_studio_error');assert.equal(telemetryEvents.at(-1).p_chain_context,null);assert.equal(telemetryEvents.at(-1).p_provider_status,null);
  gatewayFailure='credentials';
  const savedGeneration=new FormData();savedGeneration.set('savedImageId',usedImageId);const writesBeforeSavedGeneration=imageWrites.length;
  assert.equal((await request('/api/captions',{method:'POST',headers:{'X-CSRF-Token':session.csrfToken},body:savedGeneration})).status,503,'saved photos reach normal model preflight');assert.equal(imageWrites.length,writesBeforeSavedGeneration);
  const invalidSaved=new FormData();invalidSaved.set('savedImageId','../private');assert.equal((await request('/api/captions',{method:'POST',headers:{'X-CSRF-Token':session.csrfToken},body:invalidSaved})).status,400);
  assert.equal((await request('/api/captions',{method:'POST',body:generationForm})).status,403);
  assert.equal(responseWrites.length,0,'response recording belongs to Prompt Studio');assert.equal(gatewayRequests.length,3);assert.equal(gatewayRequests[0].chain_id,saveChain.id);assert.equal(gatewayRequests[0].revision,2);assert.equal(gatewayRequests[0].steps,undefined,'the client cannot replace configured prompts');
  assert.equal((await request('/api/media',{method:'POST',headers:mutationHeaders,body:JSON.stringify({title:'New',creatorId:id,prompt:'A longer situation',model:'Gemini',type:'dry'})})).status,201);
  assert.equal((await request('/api/media/'+id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({title:'Updated',creatorId:id,prompt:'A longer situation',model:'Gemini',type:'dry'})})).status,200);
  const saveForm=new FormData();saveForm.set('image',new Blob([imageBytes],{type:'image/png'}),'test.png');saveForm.set('title','Photo caption');saveForm.set('creatorId',id);saveForm.set('type','dry');saveForm.set('model','gemini-test');
  const writesBeforeClassification=imageWrites.length,mutationsBeforeClassification=mutations;
  classificationFailure=true;
  const failedClassification=await request('/api/media',{method:'POST',headers:imageHeaders,body:saveForm});
  assert.equal(failedClassification.status,502);assert.match((await failedClassification.json()).error,/not been published/);
  assert.equal(imageWrites.length,writesBeforeClassification,'classification failure must not upload the photo');
  assert.equal(mutations,mutationsBeforeClassification);assert.equal(keywordPublicationCalls.length,0);assert.equal(automaticKeywordWrites,0);
  classificationFailure=false;classificationIds=['not-a-keyword-id'];
  assert.equal((await request('/api/media',{method:'POST',headers:imageHeaders,body:saveForm})).status,502);
  assert.equal(imageWrites.length,writesBeforeClassification,'unverified classifier output must not upload the photo');
  assert.equal(mutations,mutationsBeforeClassification);assert.equal(keywordPublicationCalls.length,0);
  classificationIds=['99999999-9999-4999-8999-999999999999'];
  const publishResponse=await request('/api/media',{method:'POST',headers:{'X-CSRF-Token':session.csrfToken,origin:new URL(callbackUrl).origin},body:saveForm});assert.equal(publishResponse.status,201);assert.equal(telemetryEvents.at(-1).p_route,'caption.publish');assert.equal(telemetryEvents.at(-1).p_http_status,201);assert.equal(telemetryEvents.at(-1).p_success,true);assert.equal(telemetryEvents.at(-1).p_model,null);assert.equal(telemetryEvents.at(-1).p_chain_context,null);
  assert.equal((await publishResponse.json()).id,id);
  assert.equal(classificationRequests.at(-1).caption,'Photo caption');assert.equal(classificationRequests.at(-1).image.base64,Buffer.from(imageBytes).toString('base64'));
  assert.equal(keywordPublicationCalls.length,1);assert.equal(automaticKeywordWrites,1);
  assert.equal(keywordPublicationCalls[0].p_user_id,id);assert.equal(keywordPublicationCalls[0].p_caption,'Photo caption');
  assert.deepEqual(keywordPublicationCalls[0].p_keyword_ids,classificationIds);
  assert.equal(keywordPublicationCalls[0].p_style,'dry');assert.equal(keywordPublicationCalls[0].p_model,'gemini-test');assert.equal(keywordPublicationCalls[0].p_image_path,lastPublishedImagePath);
  const existingKeywords=keywordPublications.values().next().value!;
  existingKeywords.keywordIds=['88888888-8888-4888-8888-888888888888'];
  const mutationsBeforeRetry=mutations,writesBeforeRetry=imageWrites.length;
  const retryPublication=await request('/api/media',{method:'POST',headers:imageHeaders,body:saveForm});
  assert.equal(retryPublication.status,201);assert.equal((await retryPublication.json()).id,id);
  assert.equal(keywordPublicationCalls.length,2);assert.equal(automaticKeywordWrites,1,'an existing record keeps its keywords on a publication retry');
  assert.equal(mutations,mutationsBeforeRetry);assert.equal(imageWrites.length,writesBeforeRetry,'a retry reuses the saved photo');
  assert.deepEqual(existingKeywords.keywordIds,['88888888-8888-4888-8888-888888888888'],'the mock atomic RPC preserves Admin corrections');
  const foreignImageId='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', foreignPath='99999999-9999-4999-8999-999999999999/existing.png';
  storedImages.push({id:foreignImageId,bucket:'caption-images',name:foreignPath,size:12,mime:'image/png',references:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});imageBodies.set(`caption-images/${foreignPath}`,Buffer.from(imageBytes));
  const savedPublication=new FormData();savedPublication.set('savedImageId',foreignImageId);savedPublication.set('title','Saved photo caption');savedPublication.set('creatorId',selectedCreatorId);savedPublication.set('type','dry');savedPublication.set('model','gemini-test');
  const writesBeforeSavedPublication=imageWrites.length;assert.equal((await request('/api/media',{method:'POST',headers:imageHeaders,body:savedPublication})).status,201);assert.equal(lastPublishedImagePath,foreignPath);assert.equal(imageWrites.length,writesBeforeSavedPublication,'publication reuses the selected object path');
  assert.equal(classificationRequests.at(-1).caption,'Saved photo caption');assert.equal(classificationRequests.at(-1).image.base64,Buffer.from(imageBytes).toString('base64'));
  assert.equal(keywordPublicationCalls.at(-1).p_user_id,selectedCreatorId,'keyword publication preserves the chosen creator rather than the acting Admin');assert.equal(keywordPublicationCalls.at(-1).p_image_path,foreignPath);assert.deepEqual(keywordPublicationCalls.at(-1).p_keyword_ids,classificationIds);
  assert.equal(automaticKeywordWrites,2);
  assert.equal((await request('/api/media/'+id,{method:'DELETE',headers:{'X-CSRF-Token':session.csrfToken,origin:new URL(callbackUrl).origin}})).status,200);assert.equal(mutations,5);
  role='user';assert.equal((await request('/api/dashboard')).status,403);assert.equal((await request('/api/operations/requests')).status,403);
  for(const [path,method] of [[`/api/source-memes/${id}`,'DELETE'],[`/api/source-memes/${id}/restore`,'POST']])assert.equal((await request(path,{method,headers:mutationHeaders,body:JSON.stringify({expected_revision:1})})).status,403);
  const captionCallsBeforeForbidden=linkedCaptionWrites.length;
  for(const method of ['POST','PUT','DELETE'])assert.equal((await request(method==='POST'?linkedCaptionPath:`${linkedCaptionPath}/${id}`,{method,headers:captionHeaders,body:method==='DELETE'?undefined:captionForm()})).status,403);
  assert.equal(linkedCaptionWrites.length,captionCallsBeforeForbidden);
  const draftCallsBeforeForbidden=linkedDraftWrites.length;
  for(const method of ['POST','PUT','DELETE'])assert.equal((await request(method==='POST'?linkedDraftPath:`${linkedDraftPath}/${draftId}`,{method,headers:captionHeaders,body:method==='DELETE'?undefined:draftForm()})).status,403);
  assert.equal(linkedDraftWrites.length,draftCallsBeforeForbidden);
  const imageWritesBeforeForbidden=imageWrites.length;
  const callsBeforeForbidden=linkedRecordCalls;
  for(const path of ['/api/images',`/api/images?uuid=${imageId}`,`/api/images/${usedImageId}`,`/api/images/${usedImageId}/file`,`/api/images/${usedImageId}/links`,'/api/saved-images',`/api/saved-images/${usedImageId}/file`])assert.equal((await request(path)).status,403);
  assert.equal(linkedRecordCalls,callsBeforeForbidden);
  for(const [path,method] of [['/api/images','POST'],[`/api/images/${usedImageId}`,'PUT'],[`/api/images/${usedImageId}`,'DELETE']])assert.equal((await request(path,{method,headers:mutationHeaders,body:method==='DELETE'?undefined:'{}'})).status,403);
  assert.equal(imageWrites.length,imageWritesBeforeForbidden);
  const forbiddenResponses=await request('/admin/prompts/responses');assert.equal(forbiddenResponses.status,307);const forbiddenLogin=new URL(forbiddenResponses.headers.get('location')!,base);assert.equal(forbiddenLogin.pathname,'/login');assert.equal(forbiddenLogin.searchParams.get('error'),'forbidden');assert.equal(forbiddenLogin.searchParams.get('next'),'/admin/prompts/responses');
  assert.equal((await request('/api/prompt-responses')).status,403);assert.equal((await request('/api/prompt-responses/'+id)).status,403);
  assert.equal((await request('/api/keywords')).status,403);assert.equal((await request('/api/keyword-memes')).status,403);
  assert.equal((await request('/api/keywords',{method:'POST',headers:mutationHeaders,body:keywordBody})).status,403);assert.equal(keywordMutations,1);
  assert.equal((await request('/api/signup-domains')).status,403);assert.equal((await request('/api/signup-domains',{method:'POST',headers:mutationHeaders,body:JSON.stringify({domain:'unauthorized.edu'})})).status,403);assert.equal((await request('/api/signup-domain-policy',{method:'PUT',headers:mutationHeaders,body:JSON.stringify({restrictSignup:true})})).status,403);assert.equal(domainMutations,5);
  assert.equal((await request('/api/whitelisted-emails')).status,403);assert.equal((await request('/api/whitelisted-emails',{method:'POST',headers:mutationHeaders,body:JSON.stringify({email:'unauthorized@example.edu'})})).status,403);assert.equal((await request('/api/whitelisted-emails/'+id,{method:'PUT',headers:mutationHeaders,body:JSON.stringify({email:'unauthorized@example.edu'})})).status,403);assert.equal((await request('/api/whitelisted-emails/'+id,{method:'DELETE',headers:mutationHeaders})).status,403);assert.equal(emailMutations,3);
  assert.equal((await request('/api/prompt-chains',{method:'PUT',headers:mutationHeaders,body:JSON.stringify(saveChain)})).status,403);
  assert.equal((await request('/api/models')).status,403);
  assert.equal((await request('/api/models',{method:'POST',body:modelBody,headers:mutationHeaders})).status,403);
  assert.equal((await request('/api/models/'+model_id,{method:'DELETE',headers:mutationHeaders})).status,403);
  assert.match((await signIn()).callback.headers.get('location')!,/error=forbidden/);
  role='admin';
  const adminSignIn=await signIn();assert.match(adminSignIn.callback.headers.get('location')!,/\/admin$/);
  const adminSession=await (await request('/api/session')).json();
  assert.equal((await request('/api/logout',{method:'POST',headers:{'X-CSRF-Token':adminSession.csrfToken,origin:new URL(callbackUrl).origin}})).status,200);
  assert.equal((await request('/api/dashboard')).status,401);
 } finally {if(child.exitCode===null){child.kill('SIGTERM');await once(child,'exit');}await new Promise<void>((resolve,reject)=>mock.close(e=>e?reject(e):resolve()));}
});
