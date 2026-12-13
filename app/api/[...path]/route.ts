import { moderationAdminResponse } from '../../../lib/moderation-server';
import { randomUUID } from 'node:crypto';
import { attributeOperationsHistory, attributeOperationsMetrics } from '../../../lib/operation-attribution';
import { adminOperationName, noteAdminTelemetry, noteAdminTelemetryError, trackAdminRequest } from '../../../lib/admin-telemetry';
import { imageFingerprint, uploadUniqueImage } from '../../../lib/image-deduplication';
import { getCaptionImageDescription, saveCaptionImageDescription } from '../../../lib/caption-image-descriptions';
import { ensureImageDescriptionCache } from '../../../lib/image-description-cache-setup';
import { assertImageInputUnchanged, ImageSelectionError, resolveImageInput, savedImagesResponse } from '../../../lib/saved-images';
import { imageLibraryResponse } from '../../../lib/image-library-server';
import { keywordAdminResponse } from '../../../lib/keywords-server';
import { sourceMemesResponse } from '../../../lib/source-memes-server';
import { sourceSuggestionsResponse } from '../../../lib/source-suggestions-server';
import { captionImageResponse, captionImageSource } from '../../../lib/caption-image';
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
import { callPromptChain } from '../../../lib/prompt-chain-client';
import { classifyMemeKeywords } from '../../../lib/meme-keyword-client';
import { ProviderError } from '../../../lib/ai-provider';
import { ChainFailure, telemetryChainContext, type ChainFailureContext } from '../../../lib/chain-diagnostics';
export const dynamic='force-dynamic';
export const maxDuration=300;
async function handle(request:Request):Promise<Response> {
 const startedAt=performance.now();
 try {
  const admin=await requireAdmin(),path=new URL(request.url).pathname;
  if(path==='/api/operations' || path.startsWith('/api/operations/') || ['HEAD','OPTIONS'].includes(request.method)) return authenticatedHandle(request,admin);
  const route=adminOperationName(path,request.method),activity: 'request' | 'ai'=route==='caption.generate' || /^source\.(generate|suggestions|draft\.(metadata|choices))$/.test(route)?'ai':'request';
  return await trackAdminRequest(admin.client,{route,activity,method:request.method,startedAt},()=>authenticatedHandle(request,admin));
 } catch(error) {return NextResponse.json({error:error instanceof HttpError?error.message:'Request failed.'},{status:error instanceof HttpError?error.status:500,headers:{'Cache-Control':'no-store'}});}
}
async function authenticatedHandle(request:Request,{client,profile,csrf}:Awaited<ReturnType<typeof requireAdmin>>):Promise<Response> {
 try {
 const path=new URL(request.url).pathname, method=request.method;
 const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});
 if(path==='/api/comments' || path.startsWith('/api/comments/') || path==='/api/reports' || path.startsWith('/api/reports/')) {
  if(!['GET','POST'].includes(method)) throw new HttpError(405,'Method not allowed.');
  if(method!=='GET') await checkCsrf(request,csrf);
  return moderationAdminResponse(request,client);
 }
 if(path==='/api/source-memes' || path.startsWith('/api/source-memes/')) {
  if(!['GET','POST','PUT','DELETE'].includes(method)) throw new HttpError(405,'Method not allowed.');
  if(method!=='GET') await checkCsrf(request,csrf);
  if(path.endsWith('/suggestions')) return await sourceSuggestionsResponse(request,client,profile.user_id);
  return await sourceMemesResponse(request,client,undefined,profile.user_id);
 }
 if((path==='/api/saved-images' || path.startsWith('/api/saved-images/')) && method==='GET') return await savedImagesResponse(request,client,profile.user_id,['caption-images','profile-photos','profile pictures']);
 if(path==='/api/images' || path.startsWith('/api/images/')) {
  if(!['GET','POST','PUT','DELETE'].includes(method)) throw new HttpError(405,'Method not allowed.');
  if(method!=='GET') await checkCsrf(request,csrf);
  return await imageLibraryResponse(request,client,profile.user_id);
 }
 if(path==='/api/keywords' || path.startsWith('/api/keywords/') || path==='/api/keyword-memes' || path.startsWith('/api/keyword-memes/')) {
  if(!['GET','POST','PUT','DELETE'].includes(method)) throw new HttpError(405,'Method not allowed.');
  if(method!=='GET') await checkCsrf(request,csrf);
  return await keywordAdminResponse(request,client);
 }
 const withTelemetry=async(route:string,operation:()=>Promise<NextResponse>,details:()=>{providerStatus?:number;model?:string;errorCategory?:string;chainContext?:ChainFailureContext}=()=>({}))=>{
  noteAdminTelemetry({route});
  try{return await operation();}
  catch(error){noteAdminTelemetryError(error);throw error;}
  finally{noteAdminTelemetry(details());}
 };
 const loadCaptionChains=async()=>{
  const results=await Promise.all(['humor_project','admin_panel'].map(p_surface=>client.rpc('get_prompt_chain_for_surface',{p_surface,p_include_disabled:true})));
  if(results.some(result=>result.error || !result.data)) throw new HttpError(503,'The shared Prompt Studio chains are unavailable.');
  return results.map(result=>result.data);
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
  if(!['all','humor_project','admin_panel','prompt_studio'].includes(surface) || !['all','completed','failed'].includes(status)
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
   const chains=await loadCaptionChains();
   const usage:Record<string,string[]>={};
   for(const chain of chains || []) for(const step of chain.steps || []) if(typeof step.model_id==='string') {
    (usage[step.model_id]??=[]).push(`${chain.surface==='humor_project'?'Humor Project':'Admin Panel'} · ${step.title}`);
   }
   return json({...catalog,usage});
  }
  catch(error) { throw new HttpError(503,(error as Error).message); }
 }
 if(path==='/api/session') return json({profile:normalizeProfile(profile),csrfToken:csrf});
 if(path==='/api/operations') {
  const window=new URL(request.url).searchParams.get('window') || '24h';
  if(!['24h','7d'].includes(window)) throw new HttpError(400,'Invalid metrics window.');
  const args={p_window_hours:window==='7d'?168:24};
  let result=await client.rpc('get_admin_operations_metrics_v2',args),legacy=false;
  if(result.error && ['PGRST202','42883'].includes(result.error.code || '')) {legacy=true;result=await client.rpc('get_admin_operations_metrics',args);}
  if(result.error) throw new HttpError(502,'Could not load operations metrics. Please retry.');
  return json(attributeOperationsMetrics({...result.data,coverage:{...result.data?.coverage,legacySchema:legacy}}));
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
  const args={
   p_window_hours:window==='7d'?168:24,
   p_status_class:statusClass,
   p_method:method,
   p_route:routeName,
   p_sort_by:sortBy,
   p_sort_direction:sortDirection,
   p_limit:50,
   p_offset:offset,
  };
  let result=await client.rpc('get_admin_operations_request_page_v2',args),legacy=false;
  if(result.error && ['PGRST202','42883'].includes(result.error.code || '')) {legacy=true;result=await client.rpc('get_admin_operations_request_page',args);}
  const {data:requests,error}=result;
  if(error) {
   console.error('[operations-request-history] Query failed:',error.code);
   if(['PGRST202','PGRST203','42883','42P01'].includes(error.code || '')) throw new HttpError(503,'Request history is not set up yet. Apply 20261027194435_operations_request_history.sql to the shared Supabase project.');
   throw new HttpError(502,'Could not load operation request history.');
  }
  return json(attributeOperationsHistory({...requests,legacySchema:legacy}));
 }
 if(path==='/api/prompt-chains') {
  const [chains,catalog]=await Promise.all([loadCaptionChains(),callPromptChain(client,'/api/v1/catalog',{})]);
  return json({chains,models:catalog.models});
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
    return {...item,imageUrl:typeof imagePath==='string' && imagePath?captionImageSource(String(item.id),imagePath):''};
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
 if(path==='/api/mock-internet-memes/relink-images' && method==='POST') {
  const {data,error}=await client.rpc('admin_link_mock_internet_meme_images');
  if(error) {
   console.error('[mock-image-relink] RPC failed:',error.code);
   if(['PGRST202','PGRST203','42883'].includes(error.code || '')) throw new HttpError(503,'Mock image relinking is not installed. Apply migration 20261201215809_admin_link_mock_internet_meme_images.');
   if(error.code==='42501') throw new HttpError(403,'Admin access required.');
   throw new HttpError(502,'Could not relink the mock template images.');
  }
  if(typeof data!=='number' || !Number.isInteger(data) || data<0 || data>24) throw new HttpError(502,'The mock image relink returned an invalid result.');
  return json({updatedRows:data});
 }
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
  if(Number(request.headers.get('content-length'))>300000) throw new HttpError(413,'Prompt chain configuration is too large.');
  const text=await request.text();if(text.length>300000)throw new HttpError(413,'Prompt chain configuration is too large.');
  let body:Record<string,any>;try{body=JSON.parse(text);}catch{throw new HttpError(400,'Use valid JSON.');}
  const chain=parseCaptionPromptChain(body);
  if(!chain || !['humor_project','admin_panel'].includes(String(chain.surface))) throw new HttpError(400,'Use a named chain with 1–20 steps, a registered model per step, text outputs, and a source image on the first active step. Titles allow 100 characters and prompts allow 12,000.');
  const {data:saved,error}=await client.rpc('save_caption_chain',{p_surface:chain.surface,p_id:chain.id,p_revision:chain.revision,p_name:chain.name,p_description:chain.description,p_steps:chain.steps});
  if(error) throw new HttpError(error.code==='40001'?409:error.code==='42501'?403:400,error.code==='40001'?'This chain changed in another editor. Reload before saving.':error.code==='42501'?'Editing shared prompt chains requires superadmin access.':'Could not save the chain. Check its models, prompts and photo settings.');
  return json({id:saved});
 }
 if(path==='/api/captions' && method==='POST') {
  let telemetryContext:ChainFailureContext|undefined={surface:'admin_panel',phase:'input_validation'};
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
  const imageHash=await imageFingerprint(imageBytes);
  let cachedDescription:string|null;
  try {await ensureImageDescriptionCache(client);cachedDescription=await getCaptionImageDescription(client,imageHash);}
  catch {throw new HttpError(503,'Saved image descriptions are unavailable. Apply the caption image description migration and try again.');}
  telemetryContext={surface:'admin_panel',phase:'chain_configuration'};telemetryCategory='chain_configuration_error';
  const configuredChain=await client.rpc('get_prompt_chain_for_surface',{p_surface:'admin_panel',p_include_disabled:false});
  const promptChain=parseCaptionPromptChain(configuredChain.data);
  if(configuredChain.error || !promptChain) throw new HttpError(503,'Configure a model for each active link in Prompt Studio before generating captions.');
  try {
   const generated=await generateWithChain(client,promptChain,'all',{mimeType:photo.mime,base64:imageBytes.toString('base64')},imageHash,(model,status)=>{telemetryModel=model;telemetryProviderStatus=status;},cachedDescription??undefined);
   await assertImageInputUnchanged(client,photo);
   let warning='';
   if(generated.imageDescription) {
    try {
     const imagePath=photo.path??(await uploadUniqueImage(client,{bucket:CAPTION_IMAGE_BUCKET,userId:profile.user_id,bytes:imageBytes,contentType:photo.mime})).path;
     if(!await saveCaptionImageDescription(client,imageHash,imagePath,generated.imageDescription,photo.path?photo.updatedAt:undefined)) warning='The photo description could not be cached for reuse.';
    } catch(error) {
     console.error('[caption-image-description] Cache write failed:',(error as {code?:string}).code??'unknown');
     warning='The photo description could not be saved for reuse.';
    }
   }
   return json({...generated,warning});
  } catch(error) {
   if(error instanceof ChainFailure) {telemetryContext={...error.context,surface:'admin_panel'};telemetryCategory=error.errorCategory;telemetryModel=error.model;telemetryProviderStatus=error.status;return json({error:error.message,failedLink:telemetryChainContext(telemetryContext)},error.httpStatus);}
   if(error instanceof ProviderError) {telemetryContext=undefined;telemetryCategory='prompt_studio_error';telemetryProviderStatus=undefined;return json({error:error.message},502);}
   telemetryContext=undefined;telemetryCategory='caption_generation_error';
   return json({error:error instanceof Error?error.message:'Could not configure the selected model.'},503);
  }
  },()=>({model:telemetryModel,providerStatus:telemetryProviderStatus,chainContext:telemetryContext,errorCategory:telemetryCategory}));
 }
 const match=path.match(/^\/api\/media\/([a-f0-9-]{36})$/i);
 if((path==='/api/media' && method==='POST') || (match && ['PUT','DELETE'].includes(method))) {
 if(path==='/api/media' && method==='POST' && request.headers.get('content-type')?.startsWith('multipart/form-data')) {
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
  const style=parseHumorStyle(payload.style);
  if(!style || !profile.user_id) return json({error:'Could not verify the admin creator.'},403);
  const activeChainResult=await client.rpc('get_prompt_chain_for_surface',{p_surface:'admin_panel',p_include_disabled:false});
  const activeChain=parseCaptionPromptChain(activeChainResult.data);
  if(!activeChain) throw new HttpError(503,'The prompt chain configuration is unavailable. Please try again.');
  const promptSummary=`Caption chain (revision ${activeChain.revision}): ${activeChain.steps.map(step=>step.title).join(' → ')}`;
  let keywordIds:string[];
  try {keywordIds=await classifyMemeKeywords(client,'admin_panel',String(payload.caption),{mimeType:photo.mime,base64:imageBytes.toString('base64')});}
  catch {throw new HttpError(502,'Keywords could not be assigned. Your caption has not been published. Please try again.');}
  let imagePath:string;
  try {imagePath=photo.path ?? (await uploadUniqueImage(client,{bucket:CAPTION_IMAGE_BUCKET,userId:profile.user_id,bytes:imageBytes,contentType:photo.mime})).path;}
  catch {
   throw new HttpError(502,'Could not save the caption photo.');
  }
  const {data:saved,error}=await client.rpc('admin_create_image_generation_with_keywords',{
   p_user_id:payload.user_id,
   p_caption:payload.caption,
   p_situation:'A photo shared for a caption.',
   p_style:payload.style,
   p_model:payload.model,
   p_prompt:promptSummary,
   p_image_path:imagePath,
   p_keyword_ids:keywordIds,
  });
  if(error || !saved) {
   // Another request may already be reusing this photo. Leave unused files for
   // the image library instead of racing a concurrent caption save's cleanup.
   console.error('[admin-caption-generation] Caption save failed:',error?.message || 'No generation ID returned.');
   throw new HttpError(502,'Could not save the caption. Please try again.');
  }
  return json({id:saved},201);
  });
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
 }catch(e){noteAdminTelemetryError(e);return NextResponse.json({error:e instanceof HttpError?e.message:'Request failed.'},{status:e instanceof HttpError?e.status:500,headers:{'Cache-Control':'no-store'}});}
}
export {handle as GET,handle as POST,handle as PUT,handle as DELETE,handle as PATCH,handle as HEAD,handle as OPTIONS};
