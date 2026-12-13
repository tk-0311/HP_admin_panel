import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {SupabaseClient} from '@supabase/supabase-js';
import {adminOperationName,noteAdminTelemetry,trackAdminRequest,writeAdminTelemetry} from '../lib/admin-telemetry';

function fixture(results: any[] = [{error:null}]) {
 const calls: {name:string;args:any}[]=[];
 const client={rpc:(name:string,args:any)=>{calls.push({name,args});return Promise.resolve(results.shift() ?? {error:null});}} as unknown as Pick<SupabaseClient,'rpc'>;
 return {client,calls};
}
test('an authenticated operation records its real method, HTTP status, model and independent business failure once',async()=>{
 const f=fixture();
 const response=await trackAdminRequest(f.client,{route:'image.description.run',method:'POST',activity:'job'},async()=>
  trackAdminRequest(f.client,{route:'image.description.generate',method:'POST',activity:'job'},async()=>{
   noteAdminTelemetry({success:false,model:'gemini-test',errorCategory:'image_description_job_failed'});
   return Response.json({failed:1}, {status:200});
  }));
 assert.equal(response.status,200);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].name,'record_app_telemetry_v4');
 const args=f.calls[0].args;
 assert.equal(args.p_success,false);assert.equal(args.p_http_status,200);assert.equal(args.p_activity,'job');assert.equal(args.p_surface,'admin_panel');
 assert.equal(args.p_model,'gemini-test');assert.equal(args.p_route,'image.description.generate');assert.equal(args.p_provider_status,null);
});
test('overlapping requests do not leak model or failure metadata into one another',async()=>{
 const f=fixture();let release!:()=>void;
 const waiting=new Promise<void>(resolve=>{release=resolve;});
 const first=trackAdminRequest(f.client,{route:'source.event.generate',method:'POST'},async()=>{noteAdminTelemetry({model:'first-model',success:false});await waiting;return Response.json({}, {status:502});});
 await trackAdminRequest(f.client,{route:'admin.images.read',method:'GET'},async()=>Response.json({}));release();await first;
 const firstEvent=f.calls.find(call=>call.args.p_route==='source.event.generate')!.args;
 const second=f.calls.find(call=>call.args.p_route==='admin.images.read')!.args;
 assert.equal(firstEvent.p_model,'first-model');assert.equal(firstEvent.p_success,false);assert.equal(second.p_model,null);assert.equal(second.p_success,true);
});
test('full durations use v4 and only a missing function triggers compatible legacy fallback',async()=>{
 const f=fixture([{error:{code:'PGRST202'}},{error:null}]);
 await writeAdminTelemetry(f.client,{route:'source.article.generate',activity:'job',method:'POST',httpStatus:200,durationMs:235123});
 assert.equal(f.calls[0].args.p_duration_ms,235123);assert.equal(f.calls[1].args.p_duration_ms,120000);assert.equal(f.calls[1].args.p_chain_context,null);
 const denied=fixture([{error:{code:'42501'}}]);
 await writeAdminTelemetry(denied.client,{route:'admin.images.read',activity:'request',method:'GET',httpStatus:200,durationMs:3});
 assert.equal(denied.calls.length,1);
});
test('telemetry rejects unbounded waiting without changing the product result',async()=>{
 const client={rpc:()=>new Promise(()=>{})} as unknown as Pick<SupabaseClient,'rpc'>;
 const start=performance.now();
 await writeAdminTelemetry(client,{route:'admin.images.read',activity:'request',method:'GET',httpStatus:200,durationMs:2},10);
 assert.ok(performance.now()-start<1000);
});
test('operation names never store IDs, queries, email addresses or arbitrary paths',()=>{
 const id='11111111-1111-4111-8111-111111111111';
 assert.equal(adminOperationName(`/api/source-memes/${id}/generate`,'POST'),'source.generate');
 assert.equal(adminOperationName(`/api/images/${id}`,'DELETE'),'admin.images.delete');
 assert.equal(adminOperationName(`/api/comments/${id}/review`,'PATCH'),'admin.comments.update');
 assert.equal(adminOperationName(`/api/reports/${id}/review`,'PATCH'),'admin.reports.update');
 assert.equal(adminOperationName('/api/private@example.test','GET'),'admin.unknown');
});
test('thrown HTTP failures preserve status and never store exception messages',async()=>{
 const f=fixture();const failure=Object.assign(new Error('private request payload'),{status:409});
 await assert.rejects(trackAdminRequest(f.client,{route:'admin.images.delete',method:'DELETE'},async()=>{throw failure;}));
 const args=f.calls[0].args;assert.equal(args.p_http_status,409);assert.equal(args.p_success,false);assert.equal(args.p_provider_status,null);
 assert.doesNotMatch(JSON.stringify(args),/private request payload/);
});
