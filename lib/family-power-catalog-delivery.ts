/**
 * Deterministic selection for Family Power catalog requests. No credentials,
 * source URLs, customer addresses or external I/O belong in this module.
 * A server worker must reload the message, product & ready Storage records
 * in the same tenant before reserving a delivery and invoking a provider.
 */
export type CatalogProduct = {
  id:string; tenant_id:string; name:string; sku:string; status:string;
  metadata:Record<string,unknown>|null;
};
export type ReadyCatalogAsset = {
  id:string; tenant_id:string; filename:string; mime_type:string;
  object_path:string; status:string; byte_size:number;
};
export type CatalogKind = "sheet"|"photo";
export type CatalogRequest =
  | {kind:"none"}
  | {kind:"clarify"; text:string}
  | {kind:"catalog"; products:CatalogProduct[]; assets:CatalogKind[]};

const normalize=(s:string)=>s.normalize("NFD").replace(/\p{Diacritic}/gu,"").toLowerCase();
const power=(p:CatalogProduct)=>Number(p.metadata?.nominal_power_kw_declared);
export function resolveCatalogRequest(message:string,products:readonly CatalogProduct[],tenantId:string):CatalogRequest{
  const input=normalize(message).slice(0,4000);
  const sheet=/\b(fichas?|especificaciones?|pdf|catalogo)\b/.test(input);
  const photo=/\b(fotos?|fotografias?|imagenes?|imagen)\b/.test(input);
  if(!sheet&&!photo)return {kind:"none"};
  // A request not to send, a mixed sales/service request, or unclear unit
  // is routed to review rather than issuing a document automatically.
  if(/\b(no|nunca|sin|excepto|menos|precio|cuesta|cotiza\w*|garantia|reparacion|instalacion)\b/.test(input))
    return {kind:"clarify",text:"Confirma qué ficha o foto necesitas y te ayudamos."};
  const relevant=products.filter(p=>p.tenant_id===tenantId&&p.metadata?.category==="Inversores"&&Number.isFinite(power(p)));
  const wanted=new Set<number>();
  for(const match of input.matchAll(/(?<![\d.,])([0-9]+(?:[.,][0-9]+)?)\s*(?:kw|kilovatios|k)(?![a-z\d])/g))
    wanted.add(Number(match[1].replace(",",".")));
  const all=/\b(todos|todas|catalogo completo|cinco modelos)\b/.test(input);
  if((all&&wanted.size>0)||(!all&&wanted.size===0))return {kind:"clarify",text:"¿Qué capacidad de inversor buscas: 1.2, 1.5, 2.5, 3.6 o 5.6 kW?"};
  const selected=(all?relevant:relevant.filter(p=>wanted.has(power(p)))).sort((a,b)=>power(a)-power(b));
  if(selected.length===0||(!all&&new Set(selected.map(power)).size!==wanted.size)||
    selected.length!==new Set(selected.map(power)).size)
    return {kind:"clarify",text:"Un asesor confirmará el modelo solicitado antes de compartir la ficha."};
  return {kind:"catalog",products:selected,assets:[...(sheet?["sheet" as const]:[]),...(photo?["photo" as const]:[])]};
}

export type CatalogAttachment = {productId:string;version:string;kind:CatalogKind;sha256:string;file:ReadyCatalogAsset};
type TrustedConversation = {
  tenantId:string; tenantSlug:string; conversationId:string; inboundMessageId:string;
  direction:"inbound"|"outbound"; channelId:string; inboundChannelId:string;
  provider:string; channelStatus:string; recipientVerified:boolean;
  replyWindowOpen:boolean; automationEnabled:boolean;
};
type DeliveryPlan =
  | {status:"blocked";reason:string}
  | {status:"ready";tenantId:string;conversationId:string;channelId:string;provider:string;dedupeKey:string;attachments:CatalogAttachment[]};

export function planCatalogDelivery(ctx:TrustedConversation,request:CatalogRequest,files:readonly ReadyCatalogAsset[]):DeliveryPlan{
  const block=(reason:string)=>({status:"blocked" as const,reason});
  if(ctx.tenantSlug!=="family-power"||ctx.direction!=="inbound"||
    !ctx.inboundMessageId||!ctx.conversationId||!ctx.channelId||ctx.channelId!==ctx.inboundChannelId)
    return block("conversation_not_verified");
  if(!ctx.automationEnabled)return block("automation_disabled");
  if(!["whatsapp","instagram","messenger","email","webchat"].includes(ctx.provider))
    return block("channel_not_supported");
  if(ctx.channelStatus!=="connected"||!ctx.recipientVerified||!ctx.replyWindowOpen)
    return block("channel_not_ready");
  if(request.kind!=="catalog")return block("request_requires_review");
  const attachments:CatalogAttachment[]=[];
  for(const product of request.products){
    const m=product.metadata;
    if(product.tenant_id!==ctx.tenantId||m?.automatic_delivery_enabled!==true||
      m.technical_sheet_review_status!=="approved"||typeof m.technical_sheet_version!=="string"||
      !/^V\d{1,5}$/.test(m.technical_sheet_version))
      return block("product_not_released");
    for(const kind of request.assets){
      const id=kind==="sheet"?m.technical_sheet_file_id:m.image_file_id;
      const sha256=kind==="sheet"?m.technical_sheet_sha256:m.image_sha256;
      if(typeof sha256!=="string"||!(/^[a-f0-9]{64}$/).test(sha256))return block("asset_hash_missing");
      const match=files.filter(f=>f.id===id&&f.tenant_id===ctx.tenantId&&f.status==="ready"&&
        f.object_path.startsWith(ctx.tenantId+"/"+f.id+".")&&f.byte_size>0&&f.byte_size<=10*1024*1024&&
        (kind==="sheet"?f.mime_type==="application/pdf":f.mime_type==="image/jpeg"||f.mime_type==="image/png"));
      if(match.length!==1)return block("asset_not_ready");
      if(kind==="photo"&&m.photo_model_match_status!=="approved")return block("photo_not_released");
      attachments.push({productId:product.id,version:m.technical_sheet_version,kind,sha256,file:match[0]});
    }
  }
  if(!attachments.length)return block("no_attachments");
  return {status:"ready",tenantId:ctx.tenantId,conversationId:ctx.conversationId,channelId:ctx.channelId,
    provider:ctx.provider,dedupeKey:`family-power:catalog:${ctx.tenantId}:${ctx.conversationId}:${ctx.inboundMessageId}`,attachments};
}

/**
 * Server-side boundary. An adapter must be bound to the verified original
 * conversation/channel by its owning integration and must resolve private file
 * bytes with tenant-scoped authorization. Do not pass Drive links or arbitrary
 * recipient strings. A provider accept is not a delivery receipt.
 */
export type CatalogDeliveryTransport = {
  provider:string; tenantId:string; conversationId:string; channelId:string;
  send:(attachment:CatalogAttachment,idempotencyKey:string)=>Promise<{accepted:boolean;providerMessageId?:string}>;
};
export type CatalogDeliveryLedger = {
  // Atomically reserve the unique key, before any external send. Return false
  // for a replay, including a failed/ambiguous prior attempt.
  reserve:(key:string,plan:Extract<DeliveryPlan,{status:"ready"}>)=>Promise<boolean>;
  record:(key:string,report:{state:"accepted"|"unconfirmed";acceptedCount:number;providerMessageIds:string[]})=>Promise<void>;
};
export async function executeCatalogDelivery(plan:DeliveryPlan,transport:CatalogDeliveryTransport,ledger:CatalogDeliveryLedger){
 if(plan.status!=="ready")return {status:"blocked" as const,reason:plan.reason};
 if(transport.provider!==plan.provider||transport.tenantId!==plan.tenantId||
    transport.conversationId!==plan.conversationId||transport.channelId!==plan.channelId)
    return {status:"blocked" as const,reason:"transport_context_mismatch"};
 if(!await ledger.reserve(plan.dedupeKey,plan))return {status:"duplicate" as const};
 let acceptedCount=0;
 const providerMessageIds:string[]=[];
 try{
  for(const [i,asset] of plan.attachments.entries()){
   const result=await transport.send(asset,plan.dedupeKey+":"+i);
   if(!result.accepted||!result.providerMessageId)throw Error("provider_not_confirmed");
   acceptedCount++;providerMessageIds.push(result.providerMessageId);
  }
 }catch{
  await ledger.record(plan.dedupeKey,{state:"unconfirmed",acceptedCount,providerMessageIds});
  return {status:"unconfirmed" as const,acceptedCount};
 }
 await ledger.record(plan.dedupeKey,{state:"accepted",acceptedCount,providerMessageIds});
 return {status:"accepted" as const,acceptedCount};
}
