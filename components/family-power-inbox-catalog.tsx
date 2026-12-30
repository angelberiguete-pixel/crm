"use client";
import {useEffect,useMemo,useState} from "react";
import Link from "next/link";
import {supabase} from "@/lib/supabase";
import {resolveCatalogRequest,type CatalogProduct} from "@/lib/family-power-catalog-delivery";

export default function FamilyPowerInboxCatalog({tenantId,inboundBody,channelName,connected}:{tenantId:string;inboundBody:string;channelName:string;connected:boolean}){
 const [rows,setRows]=useState<CatalogProduct[]|null>(null),[error,setError]=useState(false);
 useEffect(()=>{
  let live=true;setRows(null);setError(false);
  void supabase.from("products").select("id,tenant_id,name,sku,status,metadata").eq("tenant_id",tenantId).limit(500)
   .then(({data,error})=>{if(live){if(error)setError(true);else setRows((data??[]) as CatalogProduct[]);}});
  return()=>{live=false;};
 },[tenantId]);
 const request=useMemo(()=>rows?resolveCatalogRequest(inboundBody,rows,tenantId):null,[inboundBody,rows,tenantId]);
 return <section className="card stack gap-8" aria-label="Biblioteca de respuestas de Family Power">
  <h3>Biblioteca de productos</h3>
  <small className="muted">Canal de origen: {channelName}. {connected?"Conectado":"Desconectado"}. Ningún envío automático se ha efectuado desde esta vista.</small>
  {error?<p role="alert">No se pudo consultar la biblioteca.</p>:rows===null?<p role="status">Consultando catálogo…</p>:<>
   <p>{rows.filter(p=>p.metadata?.library_revision).length} fichas de catálogo registradas</p>
   {request?.kind==="clarify"&&<p>{request.text}</p>}
   {request?.kind==="catalog"&&<div className="stack gap-8">
    <strong>Documentación solicitada:</strong>
    {request.products.map(p=><div key={p.id}>
     {p.name} · {String(p.metadata?.technical_sheet_version??"Sin versión")} · {request.assets.map(a=>a==="sheet"?"PDF":"Foto").join(" + ")}
     <br/><small>{p.metadata?.automatic_delivery_enabled!==true?"Revisión necesaria": "Validar archivos y autorización del canal"}</small>
    </div>)}
   </div>}
   <Link className="button small" href="/crm/products">Abrir biblioteca de productos</Link>
  </>}
 </section>;
}
