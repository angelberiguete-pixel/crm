/** YCloud media adapter. Uses actual file bytes rather than public URLs.
 * Docs: https://docs.ycloud.com/es/api-reference/guides/whatsapp-platform/upload-whatsapp-media
 * https://docs.ycloud.com/api-reference/whatsapp-messages/enqueue-a-message
 */
import type {CatalogAttachment} from "./family-power-catalog-delivery.ts";
const base="https://api.ycloud.com/v2";
const e164=/^\+[1-9]\d{7,14}$/;
const sha=async (blob:Blob)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer())),v=>v.toString(16).padStart(2,"0")).join("");
export async function verifyCatalogBlob(asset:CatalogAttachment,blob:Blob){
 const mime=asset.file.mime_type;
 return blob.size===asset.file.byte_size&&blob.size>0&&blob.size<=(asset.kind==="photo"?5:10)*1024*1024&&blob.type===mime&&
   await sha(blob)===asset.sha256;
}
export async function ycloudUploadAndEnqueue(opts:{
 attachment:CatalogAttachment;blob:Blob;from:string;to:string;externalId:string;apiKey:string;
 fetcher?:typeof fetch;canStillSend:()=>Promise<boolean>;
}):Promise<{accepted:boolean;providerMessageId?:string}>{
 const {attachment,blob,from,to,externalId,apiKey,canStillSend}=opts;
 if(!apiKey||!e164.test(from)||!e164.test(to)||!externalId||externalId.length>256||
    !await verifyCatalogBlob(attachment,blob)||!await canStillSend())return {accepted:false};
 const sender=encodeURIComponent(from),f=opts.fetcher??fetch,form=new FormData();
 const type=attachment.kind==="sheet"?"document":"image";
 const ext=attachment.kind==="sheet"?".pdf":blob.type==="image/png"?".png":".jpg";
 const stem=attachment.file.filename.normalize("NFD").replace(/\p{Diacritic}/gu,"").replace(/\.[^.]+$/,"").replace(/[^A-Za-z0-9 ._-]/g,"").trim().slice(0,100);
 const filename=(stem||"Family-Power-"+attachment.version)+ext;
 form.append("file",blob,filename);
 // Do not set Content-Type on multipart; the runtime includes its boundary.
 const uploaded=await f(base+"/whatsapp/media/"+sender+"/upload",{method:"POST",headers:{"X-API-Key":apiKey},body:form,signal:AbortSignal.timeout(12000)});
 if(!uploaded.ok)return {accepted:false};
 const media=await uploaded.json().catch(()=>null);
 if(typeof media?.id!=="string"||!media.id||media.id.length>256||!await canStillSend())return {accepted:false};
 const reply=await f(base+"/whatsapp/messages",{method:"POST",headers:{"X-API-Key":apiKey,"Content-Type":"application/json"},
  body:JSON.stringify({from,to,type,externalId,[type]:{id:media.id,...(type==="document"?{filename}:{})}}),
  signal:AbortSignal.timeout(12000)});
 if(!reply.ok)return {accepted:false};
 const result=await reply.json().catch(()=>null);
 if(typeof result?.id!=="string"||!result.id||result.id.length>256||["failed","undelivered","rejected"].includes(String(result.status).toLowerCase()))
  return {accepted:false};
 return {accepted:true,providerMessageId:result.id};
}
