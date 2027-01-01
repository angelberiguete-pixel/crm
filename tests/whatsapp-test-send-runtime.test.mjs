import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

// Execute the actual Edge handler. All authentication, storage and provider
// calls are in-memory fakes; this process must never send a real message.
const tenant='11111111-1111-4111-8111-111111111111';
const request_id='22222222-2222-4222-8222-222222222222';
const actor='33333333-3333-4333-8333-333333333333';
const phone='123456789';
const recipient='18095550123';
const config={META_WA_PHONE_NUMBER_ID:phone,META_WA_TEST_RECIPIENT:recipient,
  META_WA_ACCESS_TOKEN:'qa-fake-token',META_WA_TENANT_ID:tenant,META_WA_GRAPH_VERSION:'v99.0',
  SUPABASE_URL:'https://qa.invalid',SUPABASE_SERVICE_ROLE_KEY:'qa-admin',SUPABASE_ANON_KEY:'qa-anon'};
let handler, scenario, rows, events, calls;
function reset(overrides={}){
  scenario={role:'owner',verified:true,provider:'accepted',...overrides};
  rows=new Map(); events=[]; calls=[];
}
const makeQuery=(result)=>({eq(){return this;},limit(){return this;},maybeSingle:async()=>result});
globalThis.__qaSendCreateClient=(url,key)=>{
  assert.equal(url,config.SUPABASE_URL);
  if(key===config.SUPABASE_ANON_KEY)return {rpc:async(name)=>{
    assert.equal(name,'list_my_tenants');
    return {error:null,data:[{tenant_id:tenant,tenant_slug:'eurevector',membership_role:scenario.role,is_active:true}]};
  }};
  assert.equal(key,config.SUPABASE_SERVICE_ROLE_KEY);
  return {auth:{getUser:async()=>({error:null,data:{user:{id:actor}}})},from(table){
    if(table==='channels')return {select:()=>makeQuery({error:null,data:{provider:'whatsapp',status:'connected',external_account_id:phone,settings:{connection_verified:scenario.verified}}})};
    assert.equal(table,'whatsapp_send_attempts');
    return {
      insert:async(row)=>{
        events.push('ledger:insert');
        if(scenario.ledgerMissing)return {error:{code:'42P01'}};
        if(rows.has(row.request_id))return {error:{code:'23505'}};
        rows.set(row.request_id,{...row}); return {error:null};
      },
      update(patch){let rid,tid;return {eq(field,value){
        if(field==='request_id'){rid=value;return this;}
        assert.equal(field,'tenant_id');tid=value;assert.equal(tid,tenant);
        events.push('ledger:'+patch.status);
        if(scenario.failUpdate)return Promise.resolve({error:{code:'QA'}});
        const row=rows.get(rid);assert.ok(row);Object.assign(row,patch);
        return Promise.resolve({error:null});
      }};}
    };
  }};
};
globalThis.Deno={env:{get:k=>config[k]},serve:fn=>{handler=fn;}};
globalThis.fetch=async(url,options)=>{
  assert.equal(url,'https://graph.facebook.com/v99.0/'+phone+'/messages');
  assert.equal(options.method,'POST');
  assert.ok(rows.has(request_id),'ledger reservation must precede provider');
  assert.equal(rows.get(request_id).status,'pending');
  events.push('provider:send');calls.push(JSON.parse(options.body));
  if(scenario.provider==='timeout')throw new Error('synthetic network failure');
  if(scenario.provider==='gateway')return new Response('{}',{status:503});
  if(scenario.provider==='rejected')return new Response('{}',{status:400});
  if(scenario.provider==='missing-receipt')return new Response('{}',{status:200});
  return new Response(JSON.stringify({messages:[{id:'wamid.qa-only'}]}),{status:200});
};
const source=readFileSync(new URL('../supabase/functions/whatsapp-test-send/index.ts',import.meta.url),'utf8');
const importLine='import { createClient } from "@supabase/supabase-js";';
const policyLine='from "./policy.ts"';
assert.ok(source.includes(importLine));assert.ok(source.includes(policyLine));
const js=stripTypeScriptTypes(source.replace(importLine,'const createClient=globalThis.__qaSendCreateClient;').replace(policyLine,'from "'+new URL('../supabase/functions/whatsapp-test-send/policy.ts',import.meta.url).href+'"'),{mode:'strip'});
await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
async function send(extra={},origin='https://portal-empresia.vercel.app'){
  const res=await handler(new Request('https://qa.invalid/test-send',{method:'POST',
    headers:{origin,authorization:'Bearer qa-user','content-type':'application/json'},
    body:JSON.stringify({tenant_id:tenant,request_id,message:'Consulta QA',...extra})}));
  return {status:res.status,json:await res.json()};
}
test('missing production ledger fails closed, no provider call',async()=>{
  reset({ledgerMissing:true});
  assert.deepEqual(await send(),{status:503,json:{ok:false,error:'outbound_ledger_unavailable'}});
  assert.equal(calls.length,0);
});
test('invalid origin, other tenant, non-owner and unverified channel never reserve or send',async()=>{
  reset();assert.equal((await send({},'https://qa.invalid')).status,403);
  assert.equal((await send({tenant_id:'other'})).status,403);
  scenario.role='staff';assert.equal((await send()).status,403);
  scenario.role='owner';scenario.verified=false;assert.equal((await send()).status,409);
  assert.deepEqual(events,[]);assert.equal(calls.length,0);
});
test('reservation precedes exactly one provider call and accepts only server recipient',async()=>{
  reset();
  const r=await send({recipient_e164:'18095550999'});
  assert.deepEqual(r,{status:200,json:{ok:true,provider_accepted:true,delivery_confirmed:false,message_id:'wamid.qa-only'}});
  assert.deepEqual(events,['ledger:insert','provider:send','ledger:accepted']);
  assert.equal(calls[0].to,recipient);assert.equal(rows.get(request_id).provider_message_id,'wamid.qa-only');
  assert.match(rows.get(request_id).body_sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await send(),{status:409,json:{ok:false,error:'request_already_submitted'}});
  assert.equal(calls.length,1);
});
for(const failure of ['timeout','gateway','missing-receipt']){
  test(failure+' stays uncertain and prevents replay',async()=>{
    reset({provider:failure});
    assert.equal((await send()).json.error,'delivery_uncertain_do_not_retry');
    assert.equal(rows.get(request_id).status,'uncertain');
    assert.equal((await send()).json.error,'request_already_submitted');assert.equal(calls.length,1);
  });
}
test('explicit provider rejection is recorded, replay still prevented',async()=>{
  reset({provider:'rejected'});assert.equal((await send()).json.error,'meta_rejected_message');
  assert.equal(rows.get(request_id).status,'failed');
  assert.equal((await send()).status,409);assert.equal(calls.length,1);
});
test('provider acceptance with failed recording is not a delivery claim or retry',async()=>{
  reset({failUpdate:true});
  const r=await send();assert.deepEqual(r,{status:200,json:{ok:true,provider_accepted:true,recording_warning:true,message_id:'wamid.qa-only'}});
  assert.equal(rows.get(request_id).status,'pending');assert.equal((await send()).status,409);
  assert.equal(calls.length,1);
});
test('two concurrent requests share one reservation and one provider call',async()=>{
  reset();const results=await Promise.all([send(),send()]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal(calls.length,1);
});
