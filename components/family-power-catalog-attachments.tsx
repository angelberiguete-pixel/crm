"use client";
import {useEffect,useState} from "react";
import {supabase} from "@/lib/supabase";
import type {CatalogProduct,ReadyCatalogAsset} from "@/lib/family-power-catalog-delivery";

const bucket="crm-documents";
type Kind="sheet"|"photo";
const keys={sheet:{id:"technical_sheet_file_id",hash:"technical_sheet_sha256",title:"Ficha PDF"},photo:{id:"image_file_id",hash:"image_sha256",title:"Foto del gabinete"}} as const;
const digest=async(file:Blob)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await file.arrayBuffer())),x=>x.toString(16).padStart(2,"0")).join("");
const acceptable=(kind:Kind,mime:string)=>kind==="sheet"?mime==="application/pdf":["image/jpeg","image/png"].includes(mime);

export default function FamilyPowerCatalogAttachments({product,admin,onUpdated}:{product:CatalogProduct;admin:boolean;onUpdated:()=>void}){
 const [ready,setReady]=useState<ReadyCatalogAsset[]>([]),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const m=product.metadata??{};
 useEffect(()=>{
  let live=true;setReady([]);setError("");
  const ids=[m.technical_sheet_file_id,m.image_file_id].filter((v):v is string=>typeof v==="string");
  if(!ids.length)return;
  void supabase.from("tenant_files").select("id,tenant_id,filename,mime_type,object_path,status,byte_size")
   .eq("tenant_id",product.tenant_id).eq("status","ready").in("id",ids)
   .then(({data,error})=>{if(live){if(error)setError("No se pudieron verificar los archivos privados.");else setReady((data??[]) as ReadyCatalogAsset[]);}});
  return()=>{live=false;};
 },[product.id,product.tenant_id,m.technical_sheet_file_id,m.image_file_id]);
 function matches(kind:Kind){return ready.find(x=>x.id===m[keys[kind].id]&&x.tenant_id===product.tenant_id&&x.status==="ready"&&acceptable(kind,x.mime_type));}
 async function download(kind:Kind){
  const file=matches(kind);if(!file||busy)return;
  setBusy(true);setError("");
  try {
   const result=await supabase.storage.from(bucket).download(file.object_path);
   if(result.error||!result.data)throw Error("No se pudo descargar.");
   const expected=m[keys[kind].hash];
   if(typeof expected!=="string"||await digest(result.data)!==expected)throw Error("El archivo no coincide con la versión del catálogo.");
   const url=URL.createObjectURL(result.data),a=document.createElement("a");
   a.href=url;a.download=file.filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }catch(e){setError(e instanceof Error?e.message:"Descarga no verificada.");}
  finally{setBusy(false);}
 }
 async function upload(kind:Kind,file:File){
  if(!admin||busy)return;
  const key=keys[kind],expected=m[key.hash];
  setBusy(true);setError("");
  let pending:{id:string;path:string}|null=null;
  try{
   if(typeof expected!=="string"||!/^([a-f0-9]{64})$/.test(expected)||!acceptable(kind,file.type)||
     !file.size||file.size>10*1024*1024||await digest(file)!==expected)
     throw Error("Selecciona exactamente el archivo de la versión registrada; el contenido no coincide.");
   const identity=await supabase.auth.getUser();
   if(identity.error||!identity.data.user)throw Error("Inicia sesión nuevamente.");
   const current=await supabase.from("products").select("metadata,updated_at").eq("tenant_id",product.tenant_id).eq("id",product.id).single();
   if(current.error||!current.data||current.data.metadata?.[key.hash]!==expected)throw Error("La versión cambió; vuelve a abrir el producto.");
   const existingId=current.data.metadata?.[key.id];
   if(typeof existingId==="string")throw Error("El archivo ya está vinculado. Actualiza el producto.");
   const reserved=await supabase.from("tenant_files").insert({id:crypto.randomUUID(),tenant_id:product.tenant_id,
    uploaded_by:identity.data.user.id,filename:file.name,module_key:"sales",mime_type:file.type,byte_size:file.size})
    .select("id,object_path").single();
   if(reserved.error||!reserved.data)throw Error("No se pudo reservar el archivo.");
   pending={id:reserved.data.id,path:reserved.data.object_path};
   const stored=await supabase.storage.from(bucket).upload(pending.path,file,{contentType:file.type,upsert:false,cacheControl:"0"});
   if(stored.error)throw Error("No se completó la carga privada.");
   const finalized=await supabase.rpc("crm_finalize_tenant_file",{p_file_id:pending.id});
   if(finalized.error)throw Error("No se pudo verificar el archivo.");
   const fileId=pending.id;pending=null; // A finalized file is retained if linking fails.
   const linked=await supabase.from("products").update({metadata:{...current.data.metadata,[key.id]:fileId,
     automatic_delivery_enabled:false},updated_at:new Date().toISOString()})
    .eq("tenant_id",product.tenant_id).eq("id",product.id).eq("updated_at",current.data.updated_at).select("id").maybeSingle();
   if(linked.error||!linked.data)throw Error("Archivo privado guardado; faltó vincularlo por un cambio concurrente. Revisa Archivos privados.");
   onUpdated();
  }catch(e){
   if(pending){const removed=await supabase.storage.from(bucket).remove([pending.path]);if(!removed.error)await supabase.rpc("crm_cancel_tenant_file",{p_file_id:pending.id});}
   setError(e instanceof Error?e.message:"No se completó la carga.");
  }finally{setBusy(false);}
 }
 return <section className="card stack gap-8" aria-label="Archivos de catálogo protegidos">
  <h3>Biblioteca protegida · {String(m.technical_sheet_version??"Sin versión")}</h3>
  <small className="muted">Las referencias de Drive son internas. Para responder a clientes se requiere una copia privada verificada, revisión comercial y canal conectado.</small>
  {(["sheet","photo"] as const).map(kind=><div key={kind} className="stack gap-8">
   <strong>{keys[kind].title}: {matches(kind)?"Disponible en CRM":"Falta copiar a archivos del CRM"}</strong>
   {matches(kind)&&<button className="button small" disabled={busy} onClick={()=>void download(kind)}>Descargar archivo verificado</button>}
   {!matches(kind)&&admin&&typeof m[keys[kind].hash]==="string"&&<label>Subir versión exacta
    <input type="file" disabled={busy} accept={kind==="sheet"?"application/pdf":"image/jpeg,image/png"} onChange={e=>{const file=e.target.files?.[0];if(file)void upload(kind,file);e.target.value="";}}/>
   </label>}
  </div>)}
  {error&&<div role="alert" className="notice">{error}</div>}
  <small>Envío automático: {m.automatic_delivery_enabled===true?"habilitado en catálogo; depende del canal":"deshabilitado hasta aprobación y prueba"}</small>
 </section>;
}
