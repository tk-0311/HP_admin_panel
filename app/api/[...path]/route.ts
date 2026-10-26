import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireAdmin, checkCsrf, normalizeProfile, HttpError, logout } from '../../../lib/server';
import { mediaPayload } from '../../../lib/validation';
import {
  buildImageCaptionPrompt,
  CAPTION_IMAGE_BUCKET,
  imageExtension,
  imageFileError,
  matchesImageSignature,
  MAX_IMAGE_BYTES,
  parseCaptionOptions,
  parseHumorStyle,
  type ImageType,
} from '../../../lib/caption-generation';
export const dynamic='force-dynamic';
async function handle(request:Request) {
 try {
 const {client,profile,csrf}=await requireAdmin(); const path=new URL(request.url).pathname, method=request.method;
 const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});
 if(method==='GET') {
 if(path==='/api/session') return json({profile:normalizeProfile(profile),csrfToken:csrf});
 if(path==='/api/operations') {
  const windowHours=new URL(request.url).searchParams.get('window')==='7d'?168:24;
  const {data:metrics,error}=await client.rpc('get_admin_operations_metrics',{p_window_hours:windowHours});
  if(error) throw new HttpError(502,'Could not load operations metrics. Apply the operations telemetry migration and try again.');
  return json(metrics);
 }
 if(path==='/api/dashboard') {
  const {data:dashboard,error}=await client.rpc('get_admin_dashboard');
  if(error) throw new HttpError(502,'Could not load dashboard data.');
  const generationIds=dashboard.media.map((item:Record<string,unknown>)=>item.id).filter((id:unknown):id is string=>typeof id==='string');
  let media=dashboard.media;
  if(generationIds.length) {
   const {data:images,error:imageError}=await client.from('ai_generations').select('id,image_path').in('id',generationIds);
   if(imageError) throw new HttpError(502,'Could not load caption photos.');
   const paths=(images || []).flatMap((image:Record<string,unknown>)=>typeof image.image_path==='string'?[image.image_path]:[]);
   const signedByPath=new Map<string,string>();
   if(paths.length) {
    const {data:links,error:linkError}=await client.storage.from(CAPTION_IMAGE_BUCKET).createSignedUrls(paths,3600);
    if(linkError) throw new HttpError(502,'Could not load caption photos.');
    for(const link of links || []) if(link.path && link.signedUrl) signedByPath.set(link.path,link.signedUrl);
   }
   const imageById=new Map((images || []).map((image:Record<string,unknown>)=>[image.id,image.image_path]));
   media=dashboard.media.map((item:Record<string,unknown>)=>{
    const imagePath=imageById.get(item.id);
    return {...item,imageUrl:typeof imagePath==='string'?signedByPath.get(imagePath) || '':''};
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
 if(path==='/api/logout' && method==='POST') {await logout();return json({ok:true});}
 if(path==='/api/captions' && method==='POST') {
  const length=Number(request.headers.get('content-length') || 0);
  if(length>MAX_IMAGE_BYTES+8192) return json({error:'Choose an image smaller than 3 MB.'},413);
  let form:FormData;
  try {form=await request.formData();}catch{return json({error:'Caption request must be multipart form data.'},400);}
  const image=form.get('image');
  if(!(image instanceof File) || !image.size) return json({error:'Choose a photo first.'},400);
  const issue=imageFileError(image.size,image.type);
  if(issue) return json({error:issue},400);
  const style=parseHumorStyle(form.get('style'));
  if(!style) return json({error:'Choose a valid humor style.'},400);
  const imageBytes=Buffer.from(await image.arrayBuffer());
  if(!matchesImageSignature(imageBytes,image.type)) return json({error:'This file does not match its image format. Choose another photo.'},400);
  const key=process.env.GEMINI_API_KEY;
  const model=process.env.GEMINI_MODEL;
  if(!key || !model || !/^[a-zA-Z0-9.-]+$/.test(model)) return json({error:'Caption generation is not configured. Set GEMINI_API_KEY and GEMINI_MODEL for the admin app.'},503);
  const prompt=buildImageCaptionPrompt(style);
  const requestGemini=(modelName:string)=>fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,{
   method:'POST',cache:'no-store',signal:AbortSignal.timeout(25000),
   headers:{'Content-Type':'application/json','x-goog-api-key':key},
   body:JSON.stringify({
    contents:[{role:'user',parts:[{text:prompt},{inlineData:{mimeType:image.type,data:imageBytes.toString('base64')}}]}],
    generationConfig:{maxOutputTokens:2048,responseFormat:{text:{mimeType:'APPLICATION_JSON',schema:{type:'object',properties:{captions:{type:'array',items:{type:'string'},minItems:3,maxItems:3}},required:['captions'],additionalProperties:false}}}},
   }),
  });
  let modelUsed=model;
  let response:Response;
  try {response=await requestGemini(modelUsed);}catch(error) {
   console.error('[admin-caption-generation] Gemini request failed:',error instanceof Error?error.name:'Unknown error');
   return json({error:'Could not reach Gemini to generate captions. Please try again.'},502);
  }
  if(!response.ok && response.status===503 && modelUsed!=='gemini-3.1-flash-lite') {
   console.warn(`[admin-caption-generation] ${modelUsed} is unavailable; retrying once with gemini-3.1-flash-lite.`);
   modelUsed='gemini-3.1-flash-lite';
   try {response=await requestGemini(modelUsed);}catch(error) {
    console.error('[admin-caption-generation] Gemini fallback request failed:',error instanceof Error?error.name:'Unknown error');
    return json({error:'Gemini is temporarily unavailable. Please try again.'},502);
   }
  }
  if(!response.ok) {
   console.error('[admin-caption-generation] Gemini rejected request:',JSON.stringify({model:modelUsed,httpStatus:response.status}));
   const error=response.status===429?'Gemini is busy or its quota is exhausted. Please try later.':response.status>=500?'Gemini is temporarily unavailable. Please try again shortly.':'Gemini could not generate captions. Check the configured model and API access.';
   return json({error},502);
  }
  let body:Record<string,any>;
  try {body=await response.json();}catch{return json({error:'Gemini returned an invalid response. Please try again.'},502);}
  const candidate=body.candidates?.[0];
  if(candidate?.finishReason!=='STOP') return json({error:'Gemini could not finish these captions. Try another photo.'},502);
  const text=candidate.content?.parts?.filter((part:Record<string,unknown>)=>!part.thought).map((part:Record<string,unknown>)=>typeof part.text==='string'?part.text:'').join('');
  let captions:string[];
  try {captions=parseCaptionOptions(text || '');}catch{return json({error:'Gemini returned unusable captions. Please try again.'},502);}
  return json({captions,model:modelUsed});
 }
 const match=path.match(/^\/api\/media\/([a-f0-9-]{36})$/i);
 if((path==='/api/media' && method==='POST') || (match && ['PUT','DELETE'].includes(method))) {
 if(path==='/api/media' && method==='POST' && request.headers.get('content-type')?.startsWith('multipart/form-data')) {
  const length=Number(request.headers.get('content-length') || 0);
  if(length>MAX_IMAGE_BYTES+8192) return json({error:'Choose an image smaller than 3 MB.'},413);
  let form:FormData;
  try {form=await request.formData();}catch{return json({error:'Caption request must be multipart form data.'},400);}
  const image=form.get('image');
  if(!(image instanceof File) || !image.size) return json({error:'Choose a photo first.'},400);
  const issue=imageFileError(image.size,image.type);
  if(issue) return json({error:issue},400);
  const imageBytes=Buffer.from(await image.arrayBuffer());
  if(!matchesImageSignature(imageBytes,image.type)) return json({error:'This file does not match its image format. Choose another photo.'},400);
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
  const imagePath=`${profile.user_id}/${randomUUID()}.${imageExtension(image.type as ImageType)}`;
  const {error:uploadError}=await client.storage.from(CAPTION_IMAGE_BUCKET).upload(imagePath,imageBytes,{contentType:image.type,upsert:false});
  if(uploadError) {
   console.error('[admin-caption-generation] Photo upload failed:',uploadError.message);
   throw new HttpError(502,'Could not save the caption photo.');
  }
  const {data:saved,error}=await client.rpc('admin_create_image_generation',{
   p_user_id:payload.user_id,
   p_caption:payload.caption,
   p_situation:'A photo shared for a caption.',
   p_style:payload.style,
   p_model:payload.model,
   p_prompt:buildImageCaptionPrompt(style),
   p_image_path:imagePath,
  });
  if(error || !saved) {
   const {error:cleanupError}=await client.storage.from(CAPTION_IMAGE_BUCKET).remove([imagePath]);
   if(cleanupError) console.error('[admin-caption-generation] Could not clean up unreferenced photo:',cleanupError.message);
   console.error('[admin-caption-generation] Caption save failed:',error?.message || 'No generation ID returned.');
   throw new HttpError(502,'Could not save the caption. Please try again.');
  }
  return json({id:saved},201);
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
