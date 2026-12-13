import assert from 'node:assert/strict';
import {test} from 'node:test';
import {attributeOperation,attributeOperationsHistory,attributeOperationsMetrics} from '../lib/operation-attribution';

test('historical caption callers are identified by operation and transport without using model names',()=>{
 for(const [method,surface] of [['POST','admin_panel'],['SERVER_ACTION','humor_project']]) {
  for(const route of ['caption.generate','caption.publish']) {
   const result=attributeOperation({route,method,model:'shared-model'});
   assert.equal(result.surface,surface);assert.equal(result.activity,route==='caption.generate'?'ai':'request');
   assert.equal(result.attribution,undefined);assert.equal(result.derived,undefined);
  }
 }
 const unknown=attributeOperation({route:'caption.generate',method:'GET',model:'gemini-admin'});
 assert.equal(unknown.surface,null);assert.equal(unknown.activity,null);
});
test('known app requests, services and workers receive exact operation-based labels',()=>{
 for(const [route,method,surface,activity] of [
  ['admin.dashboard.read','GET','admin_panel','request'],['admin.images.delete','DELETE','admin_panel','request'],
  ['comments.like','SERVER_ACTION','humor_project','request'],['vote.submit','SERVER_ACTION','humor_project','request'],
  ['reports.create','SERVER_ACTION','humor_project','request'],
  ['admin.comments.read','GET','admin_panel','request'],['admin.comments.update','PATCH','admin_panel','request'],
  ['admin.reports.read','GET','admin_panel','request'],['admin.reports.update','PATCH','admin_panel','request'],
  ['images.saved','GET','humor_project','request'],['profile.save','SERVER_ACTION','humor_project','request'],
  ['studio.service.catalog','POST','prompt_studio','request'],['studio.service.source-concepts','POST','prompt_studio','ai'],
  ['studio.runs.advance','POST','prompt_studio','ai'],['studio.runs','GET','prompt_studio','request'],
  ['source.ingest','POST','admin_panel','request'],['source.draft.poll','POST','admin_panel','job'],
  ['source.draft.metadata','POST','admin_panel','ai'],['image.description.cached','POST','admin_panel','job'],
 ]) {
  const result=attributeOperation({route,method});assert.equal(result.surface,surface,route);assert.equal(result.activity,activity,route);
 }
 for(const route of ['admin.arbitrary.read','studio.arbitrary','comments.arbitrary','source.arbitrary']) {
  const result=attributeOperation({route,method:'POST'});assert.equal(result.surface,null,route);assert.equal(result.activity,null,route);
 }
});
test('stored values take precedence and trustworthy diagnostic context supplies a missing app',()=>{
 const explicit=attributeOperation({route:'caption.generate',method:'POST',surface:'humor_project',activity:'job'});
 assert.equal(explicit.surface,'humor_project');assert.equal(explicit.activity,'job');assert.equal(explicit.attribution,undefined);
 const diagnostic=attributeOperation({context:{surface:'prompt_studio'},route:'historical.unknown'});
 assert.equal(diagnostic.surface,'prompt_studio');assert.equal(diagnostic.attribution,undefined);assert.equal(diagnostic.activity,null);
 const conflict=attributeOperation({route:'caption.generate',method:'POST',chainContext:{surface:'humor_project'}});
 assert.equal(conflict.surface,null);assert.equal(conflict.activity,null);assert.equal(conflict.attribution,undefined);
});
test('manual and background source generation cannot be separated from their shared operation alone',()=>{
 for(const route of ['source.article.generate','source.event.generate']) {
  const result=attributeOperation({route,method:'POST'});
  assert.equal(result.surface,'admin_panel');assert.equal(result.activity,null);assert.match(result.activityHint,/trigger not recorded/);
  assert.equal(attributeOperation({route,method:'POST',activity:'job'}).activity,'job');
 }
});
test('legacy model aggregates identify AI work while keeping combined apps separate from individual data',()=>{
 const result=attributeOperationsMetrics({coverage:{legacySchema:true},generations:[{model:'gemini',requests:4,successes:3,failures:1,p95_ms:123}]});
 assert.equal(result.generations[0].surface,null);assert.equal(result.generations[0].surfaceHint,'Combined apps');assert.equal(result.generations[0].activity,'ai');
 assert.equal(attributeOperation({route:'caption.generate',model:'shared'},{legacyModelAggregate:true,aggregate:true}).surfaceHint,'Combined apps');
 assert.equal(result.generations[0].requests,4);assert.equal(result.generations[0].p95_ms,123);
 const explicit=attributeOperation({route:'studio.service.captions',activity:'ai'},{aggregate:true});assert.equal(explicit.surface,'prompt_studio');
 const caption=attributeOperation({route:'caption.generate'},{aggregate:true});assert.equal(caption.surface,null);assert.equal(caption.activity,'ai');
});
test('count breakdowns classify the full route totals without averaging subgroup percentiles',()=>{
 const input={totals:{requests:9,failures:2,p95Ms:1000},coverage:{legacySchema:true},routes:[
  {route:'caption.generate',method:'POST',requests:2,failures:1,p95_ms:900},
  {route:'admin.images.read',method:'GET',requests:3,failures:0,p95_ms:10},
  {route:'comments.list',method:'SERVER_ACTION',requests:4,failures:1,p95_ms:30},
 ],generations:[{model:'shared',requests:2,p95_ms:900}]};
 const original=JSON.stringify(input);const result=attributeOperationsMetrics(input);
 assert.equal(JSON.stringify(input),original,'projection must not mutate returned/stored records');
 assert.deepEqual(result.surfaces.map((row:any)=>[row.surface,row.requests,row.failures]),[['admin_panel',5,1],['humor_project',4,1]]);
 assert.equal(result.surfaces[0].p95_ms,null);assert.equal(result.surfaces[0].derived,undefined);
 assert.deepEqual(result.activities.map((row:any)=>[row.activity,row.requests]),[['request',7],['ai',2]]);
 assert.equal(result.totals.p95Ms,1000);assert.equal(result.generations[0].p95_ms,900);
 assert.equal(result.attributionSummary,undefined);
 assert.doesNotMatch(JSON.stringify(result),/"(?:derived|attribution|attributionSummary)":/);
});
test('recorded complete breakdowns preserve their real latency and incomplete groups do not invent totals',()=>{
 const recorded=attributeOperationsMetrics({totals:{requests:2},routes:[{route:'caption.generate',method:'POST',surface:'admin_panel',activity:'ai',requests:2,failures:0}],surfaces:[{surface:'admin_panel',requests:2,failures:0,p95_ms:800}],activities:[{activity:'ai',requests:2,failures:0,p95_ms:800}]});
 assert.equal(recorded.surfaces[0].p95_ms,800);assert.equal(recorded.surfaces[0].derived,undefined);
 const incomplete=attributeOperationsMetrics({totals:{requests:100},routes:[{route:'admin.images.read',method:'GET',requests:2,failures:0}]});
 assert.equal(incomplete.surfaces,undefined);assert.equal(incomplete.attributionSummary,undefined);
});
test('history projection preserves identity, outcome, duration, count and order without rewriting inputs',()=>{
 const input={total:2,offset:50,derived:true,attributionSummary:{inferredAppRequests:2},requests:[{derived:true,attribution:{surfaceSource:'operation'},id:'second',route:'caption.generate',method:'SERVER_ACTION',success:false,httpStatus:200,durationMs:234000},{id:'first',route:'source.draft.poll',method:'POST',success:true,durationMs:5}]};
 const result=attributeOperationsHistory(input);
 assert.equal(result.total,2);assert.equal(result.offset,50);assert.deepEqual(result.requests.map((row:any)=>row.id),['second','first']);
 assert.equal(result.requests[0].surface,'humor_project');assert.equal(result.requests[0].durationMs,234000);assert.equal(result.requests[0].success,false);assert.equal(result.requests[0].httpStatus,200);
 assert.equal((input.requests[0] as any).surface,undefined);
 assert.doesNotMatch(JSON.stringify(result),/"(?:derived|attribution|attributionSummary)":/);
 assert.equal(input.derived,true,'public cleanup must not rewrite inputs');
});
