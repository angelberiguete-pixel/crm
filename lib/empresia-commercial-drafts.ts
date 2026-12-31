/**
 * Empresia's internal first-contact draft helper. Never authorizes sending,
 * prices, appointments, payment, marketing follow-up, or real channel activation.
 * Explicitly scoped to the existing Empresia tenant, not client portfolios.
 */
export type CommercialIntent = "opt_out" | "human" | "catalog" | "price" | "demo" | "unknown";
export type CommercialStage = "new" | "qualification" | "human_review" | "do_not_contact";
export type CommercialDraft = {intent:CommercialIntent;stage:CommercialStage;text:string|null;nextAction:string;requiresReview:true;autoSend:false};
const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
const outcome=(intent:CommercialIntent,stage:CommercialStage,text:string|null,nextAction:string):CommercialDraft=>({intent,stage,text,nextAction,requiresReview:true,autoSend:false});

export function draftEmpresiaFirstContact(input:{tenantSlug:unknown;message:unknown;optedOut?:boolean}):CommercialDraft|null {
  // No draft for another tenant; exact tenant identifier, not a user-supplied label.
  if(input.tenantSlug!=="eurevector" || typeof input.message!=="string" || !input.message.trim() || input.message.length>2000) return null;
  const m=norm(input.message);
  // Existing opt-out has priority over any later request. Human review must
  // resolve consent; user text alone is not permission to resume outreach.
  if(input.optedOut || /\b(stop|baja|cancelar suscripcion|no me escriban|no me escribas|no me escriba|no me contacten|no me contactes|no me contacte|no me manden mensajes|no me mande mensajes|no me envien mensajes|no me envie mensajes|no quiero mensajes|no quiero recibir|no deseo recibir|dejen de escribir|deje de escribir|elimina mis datos|elimine mis datos|eliminar mis datos)\b/.test(m))
    return outcome("opt_out","do_not_contact",null,"Registrar exclusión y detener seguimientos; revisión humana.");
  if(/\b(humano|persona|asesor|hablar con|reclamo|reclamacion|queja|garantia|pago|pagos|pagar|transferencia|factura|tarjeta|contrato|devolucion|reembolso|problema con el servicio)\b/.test(m))
    return outcome("human","human_review",null,"Asignar a Ángel; no prometer condiciones, pagos ni devoluciones.");
  if(/\b(catalogo|catalogos|fichas|productos|tienda)\b/.test(m))
    return outcome("catalog","qualification","¡Hola! Gracias por escribir a Empresia. Podemos ayudarte a organizar un catálogo digital. ¿Qué tipo de productos vende tu negocio?","Confirmar alcance, fotos y precios propios del comercio; propuesta revisada antes de cotizar.");
  if(/\b(precio|precios|costo|cuanto|tarifa|plan|planes|cotizacion|cotizar|presupuesto)\b/.test(m))
    return outcome("price","qualification","Gracias por tu interés. El alcance depende de lo que necesites organizar. ¿Buscas un catálogo digital, gestión de clientes o un sistema comercial completo?","Preparar propuesta para revisión; no publicar precios ni activar cobros.");
  if(/\b(demo|demostracion|muestra|probar|crm|whatsapp|automatizacion|automatizar|ia)\b/.test(m))
    return outcome("demo","qualification","¡Hola! Con gusto revisamos una demostración con datos ficticios. ¿Qué proceso de tu negocio te gustaría mejorar primero?","Recoger objetivo, acordar demostración manual y registrar siguiente acción; conexión no prometida.");
  return outcome("unknown","new","¡Hola! Gracias por escribir a Empresia. ¿Qué vende tu negocio y qué parte de tus consultas o ventas necesitas organizar?","Revisar respuesta y calificar; no iniciar campañas.");
}
