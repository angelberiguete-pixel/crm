import {test} from "node:test";
import assert from "node:assert/strict";
import {resolveCatalogRequest,planCatalogDelivery} from "../lib/family-power-catalog-delivery.ts";
const t="tenant-a",other="tenant-b";
const powers=[1.2,1.5,2.5,3.6,5.6];
const products=powers.map(kw=>({id:"p"+kw,tenant_id:t,name:"Inversor "+kw+" kW",sku:"SKU"+kw,status:"inactive",metadata:{
 category:"Inversores",nominal_power_kw_declared:kw,technical_sheet_version:"V05",
 technical_sheet_review_status:"approved",automatic_delivery_enabled:true,
 technical_sheet_file_id:"pdf"+kw,image_file_id:"jpg"+kw,technical_sheet_sha256:"a".repeat(64),image_sha256:"b".repeat(64),photo_model_match_status:"approved"}}));
const files=products.flatMap(p=>[["pdf",p.metadata.technical_sheet_file_id,"application/pdf"],["jpg",p.metadata.image_file_id,"image/jpeg"]].map(([ext,id,mime])=>({id,tenant_id:t,filename:id+"."+ext,mime_type:mime,object_path:t+"/"+id+"."+ext,status:"ready",byte_size:1000})));
const context={tenantId:t,tenantSlug:"family-power",conversationId:"conv",inboundMessageId:"msg",direction:"inbound",channelId:"ch",inboundChannelId:"ch",provider:"whatsapp",channelStatus:"connected",recipientVerified:true,replyWindowOpen:true,automationEnabled:true};
const request=(s)=>resolveCatalogRequest(s,products,t);
test("matches comma decimal and does not confuse 1.2 with 1.5",()=>assert.deepEqual(request("pásame la ficha de 1,5 kW").products.map(p=>p.name),["Inversor 1.5 kW"]));
test("all five requested models from same tenant only",()=>assert.equal(resolveCatalogRequest("enviame todas las fichas",products.concat({...products[0],tenant_id:other}),t).products.length,5));
test("specific photo and sheet",()=>assert.deepEqual(request("foto y ficha del inversor 3.6k").assets,["sheet","photo"]));
test("without explicit document intent no automation",()=>assert.equal(request("precio 2.5 kW").kind,"none"));
test("negative, sales or vague request requires review",()=>{for(const s of ["no me envíes ficha 1.2 kW","ficha y precio de 2.5 kW","quiero una ficha","ficha 7 kW","todas las fichas menos 1.2 kW"])assert.equal(request(s).kind,"clarify");});
test("unsupported partial multi-model request does not send a subset",()=>assert.equal(request("ficha 1.2 kW y 8 kW").kind,"clarify"));
test("duplicate model records fail closed",()=>assert.equal(resolveCatalogRequest("ficha 1.2 kW",[...products,{...products[0],id:"duplicate"}],t).kind,"clarify"));
for(const provider of ["whatsapp","instagram","messenger","email","webchat"])test("same-channel delivery selection: "+provider,()=>{
 const result=planCatalogDelivery({...context,provider},request("ficha y foto 2.5 kW"),files);
 assert.equal(result.status,"ready");assert.equal(result.provider,provider);assert.equal(result.channelId,"ch");assert.deepEqual(result.attachments.map(a=>a.file.mime_type),["application/pdf","image/jpeg"]);assert.equal(result.dedupeKey,"family-power:catalog:tenant-a:conv:msg");
});
test("disconnected, another channel, opt-out, unavailable window, unverified identity or outbound fail closed",()=>{
 for(const patch of [{channelStatus:"disconnected"},{inboundChannelId:"another"},{automationEnabled:false},{replyWindowOpen:false},{recipientVerified:false},{direction:"outbound"},{tenantSlug:"other"},{provider:"manual"}])assert.equal(planCatalogDelivery({...context,...patch},request("ficha 3.6 kW"),files).status,"blocked");
});
test("pending confirmation and private Drive reference cannot send",()=>{
 const provisional=products.map(p=>({...p,metadata:{...p.metadata,technical_sheet_review_status:"pending_product_specification_confirmation",automatic_delivery_enabled:false,technical_sheet_file_id:undefined,technical_sheet_url:"https://drive.google.com/private"}}));
 assert.equal(planCatalogDelivery(context,resolveCatalogRequest("ficha 1.5kW",provisional,t),files).status,"blocked");
});
test("other tenant files, missing files and invalid object paths never send",()=>{
 for(const changed of [[],files.map(f=>({...f,tenant_id:other})),files.map(f=>({...f,object_path:other+"/"+f.id+".pdf"})),files.map(f=>({...f,status:"reserved"}))])assert.equal(planCatalogDelivery(context,request("ficha 1.5 kW"),changed).status,"blocked");
});
test("unconfirmed photo prevents photo delivery",()=>{
 const req=request("foto 1.5 kW");req.products=[{...req.products[0],metadata:{...req.products[0].metadata,photo_model_match_status:"pending"}}];
 assert.equal(planCatalogDelivery(context,req,files).reason,"photo_not_released");
});

import {executeCatalogDelivery} from "../lib/family-power-catalog-delivery.ts";
function fakeLedger(){
 const reserved=new Set(),reports=[];
 return {reports,reserve:async key=>{if(reserved.has(key))return false;reserved.add(key);return true;},
  record:async (key,report)=>{reports.push({key,...report});}};
}
test("same-channel dispatch with mock provider, one reservation prevents replay",async()=>{
 const plan=planCatalogDelivery(context,request("ficha y foto 3.6 kW"),files), ledger=fakeLedger(),calls=[];
 const transport={provider:"whatsapp",tenantId:t,conversationId:"conv",channelId:"ch",send:async (asset,key)=>{calls.push({asset,key});return {accepted:true,providerMessageId:"fake-"+calls.length};}};
 const result=await executeCatalogDelivery(plan,transport,ledger);
 assert.equal(result.status,"accepted");assert.equal(result.acceptedCount,2);
 assert.equal((await executeCatalogDelivery(plan,transport,ledger)).status,"duplicate");
 assert.equal(calls.length,2);assert.equal(ledger.reports[0].state,"accepted");
});
test("wrong recipient context and failed plan never invoke transport",async()=>{
 const plan=planCatalogDelivery(context,request("ficha 1.5kW"),files),ledger=fakeLedger();
 const transport={provider:"email",tenantId:t,conversationId:"conv",channelId:"ch",send:async()=>{throw Error("must not send");}};
 assert.equal((await executeCatalogDelivery(plan,transport,ledger)).status,"blocked");
 assert.equal((await executeCatalogDelivery({status:"blocked",reason:"not_ready"},transport,ledger)).status,"blocked");
});
test("partial acceptance stays unconfirmed, no duplicate sends on retry",async()=>{
 const plan=planCatalogDelivery(context,request("ficha y foto 3.6 kW"),files),ledger=fakeLedger();let calls=0;
 const transport={provider:"whatsapp",tenantId:t,conversationId:"conv",channelId:"ch",send:async()=>{calls++;if(calls===2)throw Error("network");return {accepted:true,providerMessageId:"fake-1"};}};
 assert.equal((await executeCatalogDelivery(plan,transport,ledger)).status,"unconfirmed");
 assert.equal(ledger.reports[0].acceptedCount,1);
 assert.equal((await executeCatalogDelivery(plan,transport,ledger)).status,"duplicate");assert.equal(calls,2);
});
