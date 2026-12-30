import type {SupabaseClient} from "@supabase/supabase-js";
import type {EventRow} from "./worker.ts";
import {resolveCatalogRequest,planCatalogDelivery,executeCatalogDelivery,type CatalogProduct,type ReadyCatalogAsset,type CatalogDeliveryLedger,type CatalogAttachment} from "../../../lib/family-power-catalog-delivery.ts";
import {verifyCatalogBlob,ycloudUploadAndEnqueue} from "../../../lib/family-power-ycloud-media.ts";
const e164=/^\+[1-9]\d{7,14}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid=(reason:string)=>({status:"blocked" as const,reason});
type Config={enabled:boolean;apiKey:string;now?:()=>number;fetcher?:typeof fetch};
function ok<T>(r:{data:T;error:unknown}):T{if(r.error)throw Error("catalog_database_unavailable");return r.data;}
type RecordRow={id:string;tenant_id:string;conversation_id:string;direction:string;sender_type:string;message_type:string;status:string;sender_contact_id:string;external_message_id:string;body:string;created_at:string;metadata:Record<string,unknown>};

/** Invoked only from authenticated automation worker, never from browser input.
 * Verify the actual stored inbound and its provider receipt, not event payload.
 */
export async function processFamilyPowerCatalogInbound(db:SupabaseClient,event:EventRow,cfg:Config){
 if(!cfg.enabled||!cfg.apiKey||event.mode!=="live"||event.event_type!=="message_received"||
  event.entity_type!=="message"||!event.entity_id||!uuid.test(event.entity_id)||!uuid.test(event.tenant_id))return invalid("disabled_or_not_live_inbound");
 const tenantId=event.tenant_id,clock=cfg.now??Date.now;
 const tenant=ok(await db.from("tenants").select("id,slug,status").eq("id",tenantId).maybeSingle());
 if(tenant?.slug!=="family-power"||tenant.status!=="active")return invalid("not_family_power");
 const inbound=ok(await db.from("messages").select("id,tenant_id,conversation_id,direction,sender_type,message_type,status,sender_contact_id,external_message_id,body,created_at,metadata")
  .eq("tenant_id",tenantId).eq("id",event.entity_id).maybeSingle()) as RecordRow|null;
 if(!inbound||inbound.direction!=="inbound"||inbound.sender_type!=="contact"||inbound.message_type!=="text"||
  inbound.status!=="received"||inbound.metadata?.provider_adapter!=="ycloud"||!inbound.external_message_id||
  !inbound.sender_contact_id||!inbound.body)return invalid("not_verified_ycloud_inbound");
 const fresh=()=>{const age=clock()-Date.parse(inbound.created_at);return Number.isFinite(age)&&age>=-60000&&age<22*60*60*1000;};
 if(!fresh())return invalid("reply_window_closed");
 const cid=inbound.conversation_id;
 const conv=ok(await db.from("conversations").select("id,channel_id,contact_id,external_thread_id,status")
  .eq("tenant_id",tenantId).eq("id",cid).maybeSingle());
 if(!conv||conv.status==="closed"||conv.contact_id!==inbound.sender_contact_id||!e164.test(conv.external_thread_id??""))return invalid("conversation_mismatch");
 const channelId=conv.channel_id,recipient=conv.external_thread_id;
 const route=ok(await db.from("ycloud_whatsapp_routes").select("business_phone_e164,verified_at,is_enabled").eq("tenant_id",tenantId).eq("channel_id",channelId).maybeSingle());
 const channel=ok(await db.from("channels").select("provider,status").eq("tenant_id",tenantId).eq("id",channelId).maybeSingle());
 const contact=ok(await db.from("contacts").select("phone,whatsapp_phone").eq("tenant_id",tenantId).eq("id",conv.contact_id).maybeSingle());
 const from=route?.business_phone_e164??"";
 if(!route?.is_enabled||!route.verified_at||!e164.test(from)||channel?.provider!=="whatsapp"||channel.status!=="connected"||
    from!==inbound.metadata.business_phone_e164||!contact||recipient!==(contact.whatsapp_phone||contact.phone))return invalid("unverified_route");
 const receipt=ok(await db.from("ycloud_whatsapp_inbound_receipts").select("id").eq("tenant_id",tenantId)
  .eq("channel_id",channelId).eq("business_phone_e164",from).eq("external_message_id",inbound.external_message_id).maybeSingle());
 if(!receipt)return invalid("provider_receipt_missing");
 const products=ok(await db.from("products").select("id,tenant_id,name,sku,status,metadata").eq("tenant_id",tenantId).limit(500)) as CatalogProduct[];
 const request=resolveCatalogRequest(inbound.body,products??[],tenantId);
 if(request.kind!=="catalog")return invalid("not_unambiguous_catalog_request");
 const ids=[...new Set(request.products.flatMap(p=>[p.metadata?.technical_sheet_file_id,p.metadata?.image_file_id]).filter((x):x is string=>typeof x==="string"&&uuid.test(x)))];
 const files=ids.length?ok(await db.from("tenant_files").select("id,tenant_id,filename,mime_type,object_path,status,byte_size")
  .eq("tenant_id",tenantId).eq("module_key","sales").eq("status","ready").in("id",ids)) as ReadyCatalogAsset[]:[];
 const plan=planCatalogDelivery({tenantId,tenantSlug:tenant.slug,conversationId:cid,inboundMessageId:inbound.id,direction:"inbound",
  channelId,inboundChannelId:channelId,provider:"whatsapp",channelStatus:channel.status,recipientVerified:true,replyWindowOpen:fresh(),automationEnabled:true},request,files??[]);
 if(plan.status!=="ready")return plan;
 // Bound a worker batch; long multi-file batches require manual review,
 // not partial sends from a timed-out worker. All files are checked first.
 if(plan.attachments.length>2)return invalid("requires_review_large_request");
 const blobs=new Map<string,Blob>();
 for(const asset of plan.attachments){
  const blob=ok(await db.storage.from("crm-documents").download(asset.file.object_path));
  if(!blob||!await verifyCatalogBlob(asset,blob))return invalid("asset_checksum_mismatch");
  blobs.set(asset.file.id,blob);
 }
 const recheck=async(asset:CatalogAttachment)=>{
  if(!fresh())return false;
  const [c,r,ch,prod,stored,person,company]=await Promise.all([
   db.from("conversations").select("channel_id,contact_id,external_thread_id,status").eq("tenant_id",tenantId).eq("id",cid).maybeSingle(),
   db.from("ycloud_whatsapp_routes").select("business_phone_e164,is_enabled,verified_at").eq("tenant_id",tenantId).eq("channel_id",channelId).maybeSingle(),
   db.from("channels").select("status,provider").eq("tenant_id",tenantId).eq("id",channelId).maybeSingle(),
   db.from("products").select("metadata").eq("tenant_id",tenantId).eq("id",asset.productId).maybeSingle(),
   db.from("tenant_files").select("id,status,object_path").eq("tenant_id",tenantId).eq("id",asset.file.id).maybeSingle(),
   db.from("contacts").select("phone,whatsapp_phone").eq("tenant_id",tenantId).eq("id",inbound.sender_contact_id).maybeSingle(),
   db.from("tenants").select("slug,status").eq("id",tenantId).maybeSingle(),
  ]);
  const current=ok(c),rr=ok(r),cc=ok(ch),m=ok(prod)?.metadata,ff=ok(stored),personNow=ok(person),companyNow=ok(company);
  return !!(companyNow?.slug==="family-power"&&companyNow.status==="active"&&personNow&&(personNow.whatsapp_phone||personNow.phone)===recipient&&current&&current.status!=="closed"&&current.channel_id===channelId&&current.contact_id===inbound.sender_contact_id&&current.external_thread_id===recipient&&
   rr?.is_enabled&&rr.verified_at&&rr.business_phone_e164===from&&cc?.provider==="whatsapp"&&cc.status==="connected"&&
   m?.automatic_delivery_enabled===true&&m.technical_sheet_review_status==="approved"&&m.technical_sheet_version===asset.version&&
   (asset.kind==="sheet"?m.technical_sheet_file_id===asset.file.id&&m.technical_sheet_sha256===asset.sha256:m.image_file_id===asset.file.id&&m.image_sha256===asset.sha256&&m.photo_model_match_status==="approved")&&
   ff?.status==="ready"&&ff.object_path===asset.file.object_path);
 };
 // The existing messages UNIQUE(tenant_id, conversation_id, external_message_id)
 // is the durable atomic reservation. Internal marker is never replaced.
 const ledger:CatalogDeliveryLedger={
  reserve:async(key,ready)=>{
   const insert=await db.from("messages").insert({tenant_id:tenantId,conversation_id:cid,direction:"internal",sender_type:"system",
    external_message_id:key,message_type:"note",status:"created",body:"Entrega de catálogo reservada para comprobación",
    metadata:{purpose:"catalog_delivery",inbound_message_id:inbound.id,channel_id:channelId,attachments:ready.attachments.map(a=>({product_id:a.productId,file_id:a.file.id,version:a.version,kind:a.kind}))}});
   if(insert.error?.code==="23505")return false;
   if(insert.error)throw Error("catalog_reservation_failed");return true;
  },
  record:async(key,report)=>{
   const update=await db.from("messages").update({status:report.state==="accepted"?"queued":"failed",body:report.state==="accepted"?"Documentación aceptada por proveedor; entrega por confirmar":"Entrega de catálogo sin confirmar; revisar antes de reintentar",
    metadata:{purpose:"catalog_delivery",inbound_message_id:inbound.id,channel_id:channelId,...report,attachments:plan.attachments.map(a=>({product_id:a.productId,file_id:a.file.id,version:a.version,kind:a.kind}))}})
    .eq("tenant_id",tenantId).eq("conversation_id",cid).eq("external_message_id",key).select("id").maybeSingle();
   if(update.error||!update.data)throw Error("catalog_ledger_update_failed");
  }
 };
 return executeCatalogDelivery(plan,{tenantId,conversationId:cid,channelId,provider:"whatsapp",send:async(asset,key)=>{
  if(!await recheck(asset))return {accepted:false};
  const marker="catalog-media:"+key;
  const pending=await db.from("messages").insert({tenant_id:tenantId,conversation_id:cid,direction:"outbound",sender_type:"system",
   external_message_id:marker,message_type:asset.kind==="sheet"?"document":"image",body:"Family Power · "+asset.version,status:"created",
   metadata:{provider:"ycloud",catalog_delivery_key:key,product_id:asset.productId,file_id:asset.file.id,version:asset.version,inbound_message_id:inbound.id}})
   .select("id").single();
  if(pending.error||!pending.data)return {accepted:false};
  let result:{accepted:boolean;providerMessageId?:string}={accepted:false};
  try{result=await ycloudUploadAndEnqueue({attachment:asset,blob:blobs.get(asset.file.id)!,from,to:recipient,externalId:pending.data.id,
    apiKey:cfg.apiKey,fetcher:cfg.fetcher,canStillSend:()=>recheck(asset)});}catch{/* Never retry an ambiguous provider call. */}
  const updated=await db.from("messages").update({status:result.accepted?"queued":"failed",...(result.accepted?{external_message_id:result.providerMessageId}:{}),
   metadata:{provider:"ycloud",catalog_delivery_key:key,product_id:asset.productId,file_id:asset.file.id,version:asset.version,
    inbound_message_id:inbound.id,provider_accepted:result.accepted,requires_status_confirmation:true,send_ambiguous:!result.accepted}})
   .eq("tenant_id",tenantId).eq("id",pending.data.id).select("id").maybeSingle();
  if(updated.error||!updated.data)throw Error("catalog_message_tracking_failed");
  return result;
 }},ledger);
}
