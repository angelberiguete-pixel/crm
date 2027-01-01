import assert from "node:assert/strict";
import test from "node:test";
import {draftEmpresiaFirstContact} from "../lib/empresia-commercial-drafts.ts";
const draft=(message,opts={})=>draftEmpresiaFirstContact({tenantSlug:"eurevector",message,...opts});
test("scope: another tenant, empty or excessive input cannot draft",()=>{
  assert.equal(draft("quiero demo",{tenantSlug:"family-power"}),null);
  assert.equal(draft(" "),null);
  assert.equal(draft("a".repeat(2001)),null);
});
test("opt-out takes precedence over pricing and demo",()=>{
  for(const m of ["STOP","NO me escriban aunque quiero precio","Cancela, no quiero recibir mensajes"]){
    const d=draft(m);assert.equal(d.stage,"do_not_contact");assert.equal(d.text,null);
  }
  assert.equal(draft("demo",{optedOut:true}).text,null);
});
test("payment and complaints require manual handling, no generated response",()=>{
  for(const m of ["Quiero una persona","Tengo una queja","Pagar: necesito una factura","Quiero el número para transferencia"]){
    const d=draft(m);assert.equal(d.stage,"human_review");assert.equal(d.text,null);
  }
});
test("catalog, price and demo drafts qualify rather than promise",()=>{
  for(const [m,i] of [["Quiero un catálogo","catalog"],["¿Cuánto cuesta?","price"],["Quiero una DEMO","demo"],["Hola","unknown"]]){
    const d=draft(m);assert.equal(d.intent,i);assert.equal(d.autoSend,false);assert.equal(d.requiresReview,true);
    assert.ok(!/RD\$|US\$|confirmado|pagado|conectado/i.test(d.text));assert.ok(d.text.includes("?"));
  }
});

test("formal and regional Spanish opt-outs suppress even a commercial request",()=>{
  for(const m of ["No me escriba más, gracias","Por favor no me contacte","No me manden mensajes aunque quiero precio","No me envíe mensajes, por favor","No deseo recibir publicidad","Elimine mis datos"]){
    const d=draft(m);assert.equal(d.stage,"do_not_contact",m);assert.equal(d.text,null,m);assert.equal(d.autoSend,false);
  }
});
test("payment, refunds and service problems are held for human review",()=>{
  for(const m of ["Quiero pagar","Deseo un reembolso","Tengo un problema con el servicio","¿Cuáles son los pagos?"]){
    const d=draft(m);assert.equal(d.stage,"human_review",m);assert.equal(d.text,null,m);assert.equal(d.autoSend,false);
  }
});
