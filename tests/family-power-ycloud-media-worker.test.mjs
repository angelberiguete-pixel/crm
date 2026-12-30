import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {processFamilyPowerCatalogInbound} from "../supabase/functions/automation-engine/family-power-catalog-worker.ts";
const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const tenantId=id(1),cid=id(2),ch=id(3),contactId=id(4),msgId=id(5),pid=id(6),fid=id(7);
const from="+18095550100",to="+18095550101",timestamp=Date.parse("2026-12-30T16:00:00Z");
const bytes=Buffer.from("%PDF-fictitious test content"),blob=new Blob([bytes],{type:"application/pdf"});
const digest=createHash("sha256").update(bytes).digest("hex");
function fixture({override={}}={}){
 const calls=[],events=[],tables={
  tenants:[{id:tenantId,slug:"family-power",status:"active"}],
  messages:[{id:msgId,tenant_id:tenantId,conversation_id:cid,direction:"inbound",sender_type:"contact",message_type:"text",status:"received",
   sender_contact_id:contactId,external_message_id:"wamid-test",body:"Envíame la ficha 1.5 kW",created_at:new Date(timestamp).toISOString(),metadata:{provider_adapter:"ycloud",business_phone_e164:from}}],
  conversations:[{id:cid,tenant_id:tenantId,channel_id:ch,contact_id:contactId,external_thread_id:to,status:"open"}],
  channels:[{id:ch,tenant_id:tenantId,provider:"whatsapp",status:"connected"}],
  contacts:[{id:contactId,tenant_id:tenantId,whatsapp_phone:to,phone:to}],
  ycloud_whatsapp_routes:[{tenant_id:tenantId,channel_id:ch,business_phone_e164:from,verified_at:"2026-12-29",is_enabled:true}],
  ycloud_whatsapp_inbound_receipts:[{id:1,tenant_id:tenantId,channel_id:ch,business_phone_e164:from,external_message_id:"wamid-test"}],
  products:[{id:pid,tenant_id:tenantId,name:"Inversor 1.5 kW",sku:"FP",status:"inactive",metadata:{
    category:"Inversores",nominal_power_kw_declared:1.5,technical_sheet_version:"V13",automatic_delivery_enabled:true,
    technical_sheet_review_status:"approved",technical_sheet_sha256:digest,technical_sheet_file_id:fid}}],
  tenant_files:[{id:fid,tenant_id:tenantId,module_key:"sales",filename:"Inversor 1.5 kW V13.pdf",mime_type:"application/pdf",object_path:tenantId+"/"+fid+".pdf",status:"ready",byte_size:blob.size}],
 };
 Object.assign(tables,override);
 let seq=100;
 const db={from(table){
  const filters=[];let op="select",values,single=false;
  const b={select(){return this},eq(k,v){filters.push(x=>x[k]===v);return this},in(k,v){filters.push(x=>v.includes(x[k]));return this},
   limit(){return this},maybeSingle(){single=true;return this},single(){single=true;return this},insert(v){op="insert";values=v;return this},update(v){op="update";values=v;return this},
   then(resolve,reject){try{
    let rows=tables[table].filter(x=>filters.every(f=>f(x)));
    if(op==="insert"){if(table==="messages"&&tables.messages.some(x=>x.tenant_id===values.tenant_id&&x.conversation_id===values.conversation_id&&x.external_message_id===values.external_message_id))return Promise.resolve({data:null,error:{code:"23505"}}).then(resolve,reject);
     const row={...structuredClone(values),id:id(seq++)};tables[table].push(row);rows=[row];events.push({op,table,row});}
    if(op==="update"){for(const x of rows)Object.assign(x,structuredClone(values));events.push({op,table,values});}
    return Promise.resolve({data:single?rows[0]??null:rows,error:null}).then(resolve,reject);
   }catch(e){return Promise.reject(e).then(resolve,reject)}}};
  return b;
 },storage:{from(bucket){assert.equal(bucket,"crm-documents");return {download:async path=>({data:blob,error:null})}}}};
 const config={enabled:true,apiKey:"not-a-real-key",now:()=>timestamp+1000,fetcher:async(url,opt)=>{
  calls.push({url,opt});
  return Response.json({id:calls.length===1?"fake-media-id":"fake-message-id",status:"accepted"});
 }};
 return {tables,calls,events,db,config,event:{id:id(9),tenant_id:tenantId,event_type:"message_received",entity_type:"message",entity_id:msgId,mode:"live",target_rule_id:null,payload:{body:"IGNORED SPURIOUS",conversation_id:id(99)},attempts:1}};
}
test("verified inbound through worker uploads exact bytes then enqueues actual document shape, mocks only",async()=>{
 const f=fixture(),r=await processFamilyPowerCatalogInbound(f.db,f.event,f.config);
 assert.equal(r.status,"accepted");assert.equal(f.calls.length,2);
 assert.match(f.calls[0].url,/whatsapp\/media\/%2B18095550100\/upload$/);
 assert.equal(f.calls[0].opt.body.get("file").type,"application/pdf");
 assert.equal(f.calls[0].opt.body.get("file").size,blob.size);
 const payload=JSON.parse(f.calls[1].opt.body);
 assert.equal(payload.from,from);assert.equal(payload.to,to);assert.equal(payload.type,"document");assert.equal(payload.document.id,"fake-media-id");assert.equal(payload.document.link,undefined);
 assert.equal(f.tables.messages.find(x=>x.direction==="outbound").status,"queued");
 assert.equal(f.tables.messages.filter(x=>x.direction==="internal").length,1);
 assert.equal((await processFamilyPowerCatalogInbound(f.db,f.event,f.config)).status,"duplicate");assert.equal(f.calls.length,2);
});
test("disabled/test mode and other tenant do not send",async()=>{
 for(const change of [f=>f.config.enabled=false,f=>f.event.mode="test",f=>f.tables.tenants[0].slug="other",f=>f.event.entity_type="contact"]){const f=fixture();change(f);assert.equal((await processFamilyPowerCatalogInbound(f.db,f.event,f.config)).status,"blocked");assert.equal(f.calls.length,0);}
});
test("unverified receipt, recipient mismatch, closed window, revoked or changed asset do not send",async()=>{
 for(const change of [f=>f.tables.ycloud_whatsapp_inbound_receipts=[],f=>f.tables.contacts[0].whatsapp_phone="+18095550103",f=>f.config.now=()=>timestamp+24*3600000,f=>f.tables.channels[0].status="disconnected",f=>f.tables.products[0].metadata.automatic_delivery_enabled=false,f=>f.tables.products[0].metadata.technical_sheet_sha256="f".repeat(64),f=>f.tables.tenant_files[0].tenant_id=id(999)]){const f=fixture();change(f);assert.equal((await processFamilyPowerCatalogInbound(f.db,f.event,f.config)).status,"blocked");assert.equal(f.calls.length,0);}
});
test("provider failure persists unconfirmed state, retry never sends again",async()=>{
 const f=fixture();f.config.fetcher=async(url,opt)=>{f.calls.push({url,opt});if(f.calls.length===1)return Response.json({id:"media"});throw Error("timeout");};
 const r=await processFamilyPowerCatalogInbound(f.db,f.event,f.config);
 assert.equal(r.status,"unconfirmed");assert.equal(f.calls.length,2);assert.equal(f.tables.messages.find(x=>x.direction==="internal").status,"failed");
 assert.equal((await processFamilyPowerCatalogInbound(f.db,f.event,f.config)).status,"duplicate");assert.equal(f.calls.length,2);
});
test("disconnect between media upload and enqueue stops external message",async()=>{
 const f=fixture();f.config.fetcher=async(url,opt)=>{f.calls.push({url,opt});f.tables.channels[0].status="disconnected";return Response.json({id:"media"});};
 const r=await processFamilyPowerCatalogInbound(f.db,f.event,f.config);
 assert.equal(r.status,"unconfirmed");assert.equal(f.calls.length,1);
});
