import { randomUUID } from 'node:crypto';
import { uploadUniqueImage } from '../../../lib/image-deduplication';
import { ImageSelectionError, resolveImageInput, savedImagesResponse } from '../../../lib/saved-images';
import { imageLibraryResponse } from '../../../lib/image-library-server';
import { captionImageResponse, captionImageUrl } from '../../../lib/caption-image';
import { NextResponse } from 'next/server';
import { requireAdmin, checkCsrf, normalizeProfile, HttpError, logout } from '../../../lib/server';
import { mediaPayload } from '../../../lib/validation';
import { signupDomainPayload, signupPolicyPayload } from '../../../lib/signup-domains';
import { signupEmailPayload } from '../../../lib/signup-emails';
import {
  CAPTION_IMAGE_BUCKET,
  MAX_IMAGE_BYTES,
  parseHumorStyle,
} from '../../../lib/caption-generation';
import { parseCaptionPromptChain } from '../../../lib/prompt-chain';
import { apiKeyPayload, modelPayload, publicModel } from '../../../lib/ai-models';
import { loadModelCatalog } from '../../../lib/model-catalog';
import { encryptApiKey } from '../../../lib/api-key-crypto';
import { generateWithChain } from '../../../lib/generate-captions';
import { ProviderError } from '../../../lib/ai-provider';
import { ChainFailure, telemetryChainContext, type ChainFailureContext } from '../../../lib/chain-diagnostics';
export const dynamic='force-dynamic';
async function handle(request:Request) {
 try {
 const {client,profile,csrf}=await requireAdmin(); const path=new URL(request.url).pathname, method=request.method;
 const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});
 if((path==='/api/saved-images' || path.startsWith('/api/saved-images/')) && method==='GET') return await savedImagesResponse(request,client,profile.user_id,['caption-images','profile-photos','profile pictures']);
 if(path==='/api/images' || path.startsWith('/api/images/')) {
  if(!['GET','POST','PUT','DELETE'].includes(method)) throw new HttpError(405,'Method not allowed.');
  if(method!=='GET') await checkCsrf(request,csrf);
  return await imageLibraryResponse(request,client,profile.user_id);
 }
 const recordTelemetry=async(event:{route:string;method:'POST';success:boolean;httpStatus:number;durationMs:number;errorCategory?:string;providerStatus?:number;model?:string;chainContext?:ChainFailureContext})=>{
  try{
   const {error}=await client.rpc('record_app_telemetry_v3',{
    p_route:event.route,p_method:event.method,p_success:event.success,p_duration_ms:Math.min(120000,Math.max(0,Math.round(event.durationMs))),p_http_status:event.httpStatus,p_error_category:event.errorCategory??null,p_provider_status:event.providerStatus??null,p_model:event.model&&event.model.length<=100?event.model:null,p_chain_context:event.success?null:telemetryChainContext(event.chainContext),
   });
   if(error)console.warn('[admin-telemetry] Write failed:',error.code);
  }catch{console.warn('[admin-telemetry] Write failed.');}
 };
 const withTelemetry=async(route:string,operation:()=>Promise<NextResponse>,details:()=>{providerStatus?:number;model?:string;errorCategory?:string;chainContext?:ChainFailureContext}=()=>({}))=>{
  const startedAt=Date.now();let httpStatus=500;
  try{const response=await operation();httpStatus=response.status;return response;}
  catch(error){httpStatus=error instanceof HttpError?error.status:500;throw error;}
  finally{const extra=details();await recordTelemetry({route,method:'POST',success:httpStatus>=200&&httpStatus<400,httpStatus,durationMs:Date.now()-startedAt,...extra,errorCategory:httpStatus>=400?(extra.errorCategory || 'admin_operation_error'):undefined});}
 };
 if(method==='GET') {
 if(path==='/api/signup-domains' || path==='/api/whitelisted-emails') {
  const emailList=path==='/api/whitelisted-emails', field=emailList?'email':'domain', table=emailList?'whitelisted_signup_emails':'allowed_signup_domains';
  const params=new URL(request.url).searchParams, search=(params.get('q') || '').trim().toLowerCase(), offsetText=params.get('offset') || '0';
  const offset=Number(offsetText);
  if(search.length>(emailList?254:253) || !/^(0|[1-9][0-9]*)$/.test(offsetText) || !Number.isSafeInteger(offset) || offset>1000000) throw new HttpError(400,'Invalid signup access search.');
  let query=client.from(table).select(`id,${field},created_at,updated_at`,{count:'exact'});
  if(search) query=query.ilike(field,`%${search.replace(/[\\%_]/g,'\\$&')}%`);
  const [list,settings]=await Promise.all([query.order(field).range(offset,offset+24),client.from('signup_domain_settings').select('restrict_signup,updated_at').eq('singleton',true).single()]);
  if(list.error || settings.error) {console.error('[signup-access] Read failed:',list.error?.code || settings.error?.code);throw new HttpError(503,'Signup access settings are unavailable. Please try again later.');}
  return json({[emailList?'emails':'domains']:list.data || [],total:list.count ?? 0,offset,limit:25,restrictSignup:settings.data.restrict_signup});
 }
 if(path==='/api/prompt-responses') {
  const params=new URL(request.url).searchParams;
  const surface=params.get('surface') || 'all', status=params.get('status') || 'all', offsetText=params.get('offset') || '0';
  const offset=Number(offsetText);
  if(!['all','humor_project','admin_panel'].includes(surface) || !['all','completed','failed'].includes(status)
    || !/^(0|[1-9][0-9]*)$/.test(offsetText) || !Number.isSafeInteger(offset) || offset>1000000) throw new HttpError(400,'Invalid response history filters.');
  let query=client.from('ai_caption_chain_runs').select('id,surface,status,duration_ms,step_count,failure_phase,created_at',{count:'exact'});
  if(surface!=='all') query=query.eq('surface',surface);
  if(status!=='all') query=query.eq('status',status);
  const {data:runs,count,error}=await query.order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+19);
  if(error) {console.error('[chain-responses] List failed:',error.code);throw new HttpError(503,'Response history is unavailable. Please try again later.');}
  return json({runs:runs || [],total:count ?? 0,offset,limit:20});
 }
 const responseMatch=path.match(/^\/api\/prompt-responses\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
 if(responseMatch) {
  const {data:run,error}=await client.from('ai_caption_chain_runs').select('id,surface,status,duration_ms,step_count,failure_phase,created_at,steps').eq('id',responseMatch[1]).maybeSingle();
  if(error) {console.error('[chain-responses] Detail failed:',error.code);throw new HttpError(503,'These responses are unavailable. Please try again later.');}
  if(!run) throw new HttpError(404,'This response history could not be found.');
  return json({run});
 }
 const imageMatch=path.match(/^\/api\/caption-images\/([^/]+)$/);
 if(imageMatch) return captionImageResponse(client,imageMatch[1]);
 if(path==='/api/models') {
  try {
   const catalog=await loadModelCatalog(client);
   const {data:chains,error}=await client.rpc('admin_list_caption_prompt_chains');
   if(error) throw new Error('Could not load prompt-link model usage.');
   const usage:Record<string,string[]>={};
   for(const chain of chains || []) for(const step of chain.steps || []) if(typeof step.modelId==='string') {
    (usage[step.modelId]??=[]).push(`${chain.surface==='humor_project'?'Humor Project':'Admin Panel'} · ${step.title}`);
   }
   return json({...catalog,usage});
  }
  catch(error) { throw new HttpError(503,(error as Error).message); }
 }
 if(path==='/api/session') return json({profile:normalizeProfile(profile),csrfToken:csrf});
 if(path==='/api/operations') {
  const windowHours=new URL(request.url).searchParams.get('window')==='7d'?168:24;
  const {data:metrics,error}=await client.rpc('get_admin_operations_metrics',{p_window_hours:windowHours});
  if(error) throw new HttpError(502,'Could not load operations metrics. Apply the operations telemetry migration and try again.');
  return json(metrics);
 }
 if(path==='/api/operations/requests') {
  const query=new URL(request.url).searchParams;
  const window=query.get('window') || '24h';
  const statusClass=query.get('statusClass') || 'all';
  const method=query.get('method') || 'all';
  const routeName=query.get('route') || 'all';
  const sortBy=query.get('sortBy') || 'created_at';
  const sortDirection=query.get('sortDirection') || 'desc';
  const offsetText=query.get('offset') || '0';
  const offset=Number(offsetText);
  if(!['24h','7d'].includes(window)
    || !['all','2xx','3xx','4xx','5xx','unknown'].includes(statusClass)
    || !['all','GET','POST','PUT','PATCH','DELETE','SERVER_ACTION'].includes(method)
    || routeName.length>100
    || !['created_at','http_status','method','route'].includes(sortBy)
    || !['asc','desc'].includes(sortDirection)
    || !/^(0|[1-9][0-9]*)$/.test(offsetText)
    || !Number.isSafeInteger(offset) || offset>1000000) {
   throw new HttpError(400,'Invalid request log filters.');
  }
  const {data:requests,error}=await client.rpc('get_admin_operations_request_page',{
   p_window_hours:window==='7d'?168:24,
   p_status_class:statusClass,
   p_method:method,
   p_route:routeName,
   p_sort_by:sortBy,
   p_sort_direction:sortDirection,
   p_limit:50,
   p_offset:offset,
  });
  if(error) {
   console.error('[operations-request-history] Query failed:',error.code);
   if(['PGRST202','PGRST203','42883','42P01'].includes(error.code || '')) throw new HttpError(503,'Request history is not set up yet. Apply 20261027194435_operations_request_history.sql to the shared Supabase project.');
   throw new HttpError(502,'Could not load operation request history.');
  }
  return json(requests);
 }
 if(path==='/api/prompt-chains') {
  const {data:chains,error}=await client.rpc('admin_list_caption_prompt_chains');
  if(error) throw new HttpError(503,'Prompt management is not set up yet. Apply the caption chain migrations and try again.');
  if(Array.isArray(chains) && chains.some((chain:unknown)=>!chain || typeof chain!=='object' || (chain as Record<string,unknown>).executionMode!=='sequential')) {
   throw new HttpError(503,'Apply the sequential-only caption chain migration before editing chains.');
  }
  return json({chains:Array.isArray(chains)?chains:[]});
 }
 if(path==='/api/dashboard') {
  const {data:dashboard,error}=await client.rpc('get_admin_dashboard');
  if(error) throw new HttpError(502,'Could not load dashboard data.');
  const generationIds=dashboard.media.map((item:Record<string,unknown>)=>item.id).filter((id:unknown):id is string=>typeof id==='string');
  let media=dashboard.media;
  if(generationIds.length) {
   const {data:images,error:imageError}=await client.from('ai_generations').select('id,image_path').in('id',generationIds);
   if(imageError) throw new HttpError(502,'Could not load caption photos.');
   const imageById=new Map((images || []).map((image:Record<string,unknown>)=>[image.id,image.image_path]));
   media=dashboard.media.map((item:Record<string,unknown>)=>{
    const imagePath=imageById.get(item.id);
    return {...item,imageUrl:typeof imagePath==='string'?captionImageUrl(String(item.id)):''};
   });
  }
  return json({
   ...dashboard,
   media,
   users:dashboard.users.map((user:Record<string,unknown>)=>({...user,joinedAt:user.joined_at})),
   analytics:Object.fromEntries(Object.entries(dashboard.analytics).map(([key,value])=>[key.replace(/_([a-z])/g,(_,letter:string)=>letter.toUpperCase()),value])),
  });
 }
 }
 if(['POST','PUT','DELETE'].includes(method)) {
 await checkCsrf(request,csrf);
 const signupEntryMatch=path.match(/^\/api\/(signup-domains|whitelisted-emails)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
 if((['/api/signup-domains','/api/whitelisted-emails'].includes(path) && method==='POST') || (signupEntryMatch && ['PUT','DELETE'].includes(method)) || (path==='/api/signup-domain-policy' && method==='PUT')) {
  const emailList=path==='/api/whitelisted-emails' || signupEntryMatch?.[1]==='whitelisted-emails';
  const table=emailList?'whitelisted_signup_emails':'allowed_signup_domains', field=emailList?'email':'domain', label=emailList?'whitelisted email address':'signup domain';
  if(method==='DELETE') {
   const {data,error}=await client.from(table).delete().eq('id',signupEntryMatch![2]).select('id');
   if(error) throw new HttpError(502,`Could not remove this ${label}.`);
   if(!data?.length) throw new HttpError(404,`This ${label} no longer exists.`);
   return json({deleted:true});
  }
  const text=await request.text();
  if(Buffer.byteLength(text)>1024) throw new HttpError(413,'Signup access settings are too large.');
  let body:unknown;try{body=JSON.parse(text);}catch{throw new HttpError(400,'Enter valid signup access settings.');}
  if(path==='/api/signup-domain-policy') {
   let payload;try{payload=signupPolicyPayload(body);}catch(error){throw new HttpError(400,(error as Error).message);}
   const {data,error}=await client.from('signup_domain_settings').update(payload).eq('singleton',true).select('restrict_signup').single();
   if(error) throw new HttpError(502,'Could not change signup restrictions.');
   return json({restrictSignup:data.restrict_signup});
  }
  let payload:Record<string,string>;try{payload=emailList?signupEmailPayload(body):signupDomainPayload(body);}catch(error){throw new HttpError(400,(error as Error).message);}
  const query=method==='POST'?client.from(table).insert(payload):client.from(table).update(payload).eq('id',signupEntryMatch![2]);
  const {data,error}=await query.select(`id,${field},created_at,updated_at`).maybeSingle();
  if(error?.code==='23505') throw new HttpError(409,emailList?'This email address is already whitelisted.':'This signup domain is already on the list.');
  if(error?.code==='23514') throw new HttpError(400,emailList?'Enter a valid email address.':'Enter a valid email domain.');
  if(error) throw new HttpError(502,`Could not save this ${label}.`);
  if(!data) throw new HttpError(404,`This ${label} no longer exists.`);
  return json({[field]:data},method==='POST'?201:200);
 }
 const modelMatch=path.match(/^\/api\/models\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
 if((path==='/api/models' && method==='POST') || (path==='/api/models/defaults' && method==='PUT') || (modelMatch && method==='PUT')) {
  const text=await request.text();
  if(Buffer.byteLength(text)>8192) return json({error:'Model configuration is too large.'},413);
  let body:Record<string,unknown>;
  try { body=JSON.parse(text); if(!body || Array.isArray(body) || typeof body!=='object') throw new Error(); }
  catch { return json({error:'Model configuration must be valid JSON.'},400); }
  if(modelMatch) {
   let key;
   try { key=apiKeyPayload(body.api_key); } catch(error) { return json({error:(error as Error).message},400); }
   const {data:model,error:lookupError}=await client.from('ai_models').select('id,name,model_id,provider,api_base_url').eq('id',modelMatch[1]).maybeSingle();
   if(lookupError) throw new HttpError(502,'Could not load this model.');
   if(!model) throw new HttpError(404,'Model not found.');
   if(!key && model.provider==='openai_compatible') throw new HttpError(400,'Enter an API key for this custom provider.');
   let encrypted:string|null=null;
   try { if(key) encrypted=encryptApiKey(key,model); } catch(error) { throw new HttpError(503,(error as Error).message); }
   const {data:updated,error}=await client.from('ai_models').update({encrypted_api_key:encrypted}).eq('id',model.id).select('id');
   if(error) throw new HttpError(502,'Could not update this API key.');
   if(!updated?.length) throw new HttpError(404,'Model not found.');
   return json({ok:true});
  }
  if(method==='POST') {
   let payload;let key;
   try { payload=modelPayload(body);key=apiKeyPayload(body.api_key); } catch(error) { return json({error:(error as Error).message},400); }
   if(payload.provider==='openai_compatible' && !key) throw new HttpError(400,'Enter an API key for this custom provider.');
   const id=randomUUID();let encrypted:string|null=null;
   try { if(key) encrypted=encryptApiKey(key,{...payload,id}); } catch(error) { throw new HttpError(503,(error as Error).message); }
   const {data,error}=await client.from('ai_models').insert({...payload,id,encrypted_api_key:encrypted}).select('id,name,model_id,provider,api_base_url,has_api_key').single();
   if(error) {
    if(error.code==='23505') throw new HttpError(409,'This model ID is already registered for this provider and API URL.');
    console.error('[admin-models] Add failed:',error.code);
    throw new HttpError(502,'Could not add the model. Please try again.');
   }
   return json({model:publicModel(data)},201);
  }
  if(!['admin_panel','humor_project'].includes(String(body.surface)) || typeof body.model_id!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.model_id)) return json({error:'Choose an app and a model from the library.'},400);
  const {error}=await client.from('ai_model_defaults').upsert({surface:body.surface,model_id:body.model_id},{onConflict:'surface'});
  if(error) {
   if(error.code==='23503') throw new HttpError(409,'This model is no longer available. Refresh and choose another model.');
   throw new HttpError(502,'Could not update the default model.');
  }
  return json({ok:true});
 }
 if(modelMatch && method==='DELETE') {
  const {data,error}=await client.from('ai_models').delete().eq('id',modelMatch[1]).select('id');
  if(error) {
   if(error.code==='23503') throw new HttpError(409,'Reassign prompt links and new-link defaults using this model before deleting it.');
   throw new HttpError(502,'Could not delete the model.');
  }
  return data?.length?json({id:modelMatch[1]}):json({error:'Model not found.'},404);
 }
 if(path==='/api/logout' && method==='POST') {await logout();return json({ok:true});}
 if(path==='/api/prompt-chains' && method==='PUT') {
  const length=Number(request.headers.get('content-length') || 0);
  if(length>25000) return json({error:'Prompt chain configuration is too large.'},413);
  let body:Record<string,any>;
  try {body=await request.json();}catch{return json({error:'Prompt chain configuration must be valid JSON.'},400);}
  if(!body || Array.isArray(body) || typeof body!=='object'
    || !['humor_project','admin_panel'].includes(body.surface)
    || (body.executionMode!==undefined && body.executionMode!=='sequential')
    || !Array.isArray(body.steps) || body.steps.length<1 || body.steps.length>5
    || body.steps.some((step:Record<string,unknown>)=>!step || typeof step!=='object'
      || typeof step.title!=='string' || !step.title.trim() || step.title.trim().length>80
      || typeof step.prompt!=='string' || !step.prompt.trim() || step.prompt.trim().length>3000
      || typeof step.enabled!=='boolean'
      || typeof step.modelId!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(step.modelId)
      || typeof step.includeImage!=='boolean')
    || !body.steps.some((step:Record<string,unknown>)=>step.enabled===true)
    || body.steps.find((step:Record<string,unknown>)=>step.enabled===true)?.includeImage!==true) {
   return json({error:'Use 1–5 sequential links, assign every link a model, and include the photo in the first active link. Keep titles under 80 characters and prompts under 3000.'},400);
  }
  const {data:saved,error}=await client.rpc('admin_save_caption_prompt_chain',{
   p_surface:body.surface,
   p_execution_mode:'sequential',
   p_steps:body.steps.map((step:Record<string,unknown>)=>({title:String(step.title).trim(),prompt:String(step.prompt).trim(),enabled:step.enabled,modelId:step.modelId,includeImage:step.includeImage})),
  });
  if(error) {
   console.error('[admin-prompt-chain] Save failed:',error.code);
   if(['PGRST202','PGRST204','PGRST205','42883'].includes(error.code || '')) throw new HttpError(503,'Prompt management is not set up yet. Apply the shared caption prompt chains migration and try again.');
   if(error.code==='22023') throw new HttpError(400,'Check each link’s model and photo setting. The first active link must receive the photo.');
   throw new HttpError(502,'Could not save the prompt chain. Please try again.');
  }
  return json({saved});
 }
 if(path==='/api/captions' && method==='POST') {
  let telemetryContext:ChainFailureContext={surface:'admin_panel',phase:'input_validation'};
  let telemetryCategory='validation';
  let telemetryModel:string|undefined;
  let telemetryProviderStatus:number|undefined;
  return await withTelemetry('caption.generate',async()=>{
  const length=Number(request.headers.get('content-length') || 0);
  if(length>MAX_IMAGE_BYTES+8192) return json({error:'Choose an image smaller than 3 MB.'},413);
  let form:FormData;
  try {form=await request.formData();}catch{return json({error:'Caption request must be multipart form data.'},400);}
  let photo;
  try {photo=await resolveImageInput(client,form);} catch(error) {throw new HttpError(error instanceof ImageSelectionError?error.status:500,(error as Error).message);}
  const imageBytes=Buffer.from(photo.bytes);
  telemetryContext={surface:'admin_panel',phase:'chain_configuration'};telemetryCategory='chain_configuration_error';
  let catalog;
  try { catalog=await loadModelCatalog(client); } catch(error) { throw new HttpError(503,(error as Error).message); }
  const configuredChain=await client.rpc('get_admin_panel_caption_prompt_chain');
  const promptChain=parseCaptionPromptChain(configuredChain.data);
  if(configuredChain.error || !promptChain) throw new HttpError(503,'Configure a model for each active link in Prompt Studio before generating captions.');
  try {
   return json(await generateWithChain(client,catalog,promptChain,'all',{mimeType:photo.mime,base64:imageBytes.toString('base64')},(model,status)=>{telemetryModel=model;telemetryProviderStatus=status;}));
  } catch(error) {
   if(error instanceof ChainFailure) {telemetryContext={...error.context,surface:'admin_panel'};telemetryCategory=error.errorCategory;telemetryModel=error.model;telemetryProviderStatus=error.status;return json({error:error.message,failedLink:telemetryChainContext(telemetryContext)},error.httpStatus);}
   if(error instanceof ProviderError) return json({error:error.message},502);
   return json({error:error instanceof Error?error.message:'Could not configure the selected model.'},503);
  }
  },()=>({model:telemetryModel,providerStatus:telemetryProviderStatus,chainContext:telemetryContext,errorCategory:telemetryCategory}));
 }
 const match=path.match(/^\/api\/media\/([a-f0-9-]{36})$/i);
 if((path==='/api/media' && method==='POST') || (match && ['PUT','DELETE'].includes(method))) {
 if(path==='/api/media' && method==='POST' && request.headers.get('content-type')?.startsWith('multipart/form-data')) {
  let telemetryModel:string|undefined;
  return await withTelemetry('caption.publish',async()=>{
  const length=Number(request.headers.get('content-length') || 0);
  if(length>MAX_IMAGE_BYTES+8192) return json({error:'Choose an image smaller than 3 MB.'},413);
  let form:FormData;
  try {form=await request.formData();}catch{return json({error:'Caption request must be multipart form data.'},400);}
  let photo;
  try {photo=await resolveImageInput(client,form);} catch(error) {throw new HttpError(error instanceof ImageSelectionError?error.status:500,(error as Error).message);}
  const imageBytes=Buffer.from(photo.bytes);
  let payload;
  try {payload=mediaPayload({
   title:form.get('title'),
   creatorId:form.get('creatorId'),
   prompt:'A photo shared for a caption.',
   type:form.get('type'),
   model:form.get('model'),
  },true);}catch(error){return json({error:(error as Error).message},400);}
  telemetryModel=typeof payload.model==='string'?payload.model:undefined;
  const style=parseHumorStyle(payload.style);
  if(!style || !profile.user_id) return json({error:'Could not verify the admin creator.'},403);
  const activeChainResult=await client.rpc('get_admin_panel_caption_prompt_chain');
  const activeChain=parseCaptionPromptChain(activeChainResult.data);
  if(!activeChain) throw new HttpError(503,'The prompt chain configuration is unavailable. Please try again.');
  const promptSummary=`Caption chain (${activeChain.executionMode}): ${activeChain.steps.map(step=>step.title).join(' → ')}`;
  let imagePath:string;
  try {imagePath=photo.path ?? (await uploadUniqueImage(client,{bucket:CAPTION_IMAGE_BUCKET,userId:profile.user_id,bytes:imageBytes,contentType:photo.mime})).path;}
  catch {
   throw new HttpError(502,'Could not save the caption photo.');
  }
  const {data:saved,error}=await client.rpc('admin_create_image_generation',{
   p_user_id:payload.user_id,
   p_caption:payload.caption,
   p_situation:'A photo shared for a caption.',
   p_style:payload.style,
   p_model:payload.model,
   p_prompt:promptSummary,
   p_image_path:imagePath,
  });
  if(error || !saved) {
   // Another request may already be reusing this photo. Leave unused files for
   // the image library instead of racing a concurrent caption save's cleanup.
   console.error('[admin-caption-generation] Caption save failed:',error?.message || 'No generation ID returned.');
   throw new HttpError(502,'Could not save the caption. Please try again.');
  }
  return json({id:saved},201);
  },()=>({model:telemetryModel}));
 }
 let body:Record<string,unknown>={};
 if(method!=='DELETE') { const text=await request.text(); if(Buffer.byteLength(text)>100000) return json({error:'Request body too large.'},413); try {body=JSON.parse(text); if(!body || Array.isArray(body) || typeof body!=='object') throw Error();}catch{return json({error:'Request body must be valid JSON.'},400);} }
 if(method==='DELETE') {
  const {data:deleted,error}=await client.rpc('admin_delete_generation',{p_id:match?.[1]});
  if(error) throw new HttpError(502,'Could not delete generation.');
  return deleted?json({id:match?.[1]}):json({error:'Generation not found.'},404);
 }
 let payload;try {payload=mediaPayload(body,true);}catch(e){return json({error:(e as Error).message},400);}
 const {data:saved,error}=await client.rpc('admin_save_generation',{
  p_id:match?.[1] || null,
  p_user_id:payload.user_id,
  p_caption:payload.caption,
  p_situation:payload.situation,
  p_style:payload.style,
  p_model:payload.model,
 });
 if(error) throw new HttpError(502,'Could not save generation.');
 if(!saved) return json({error:'Generation not found.'},404);
 return json({id:saved},method==='POST'?201:200);
 }
 }
 return json({error:'Not found.'},404);
 }catch(e){return NextResponse.json({error:e instanceof HttpError?e.message:'Request failed.'},{status:e instanceof HttpError?e.status:500,headers:{'Cache-Control':'no-store'}});}
}
export {handle as GET,handle as POST,handle as PUT,handle as DELETE,handle as PATCH,handle as HEAD,handle as OPTIONS};
