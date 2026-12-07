import test from "node:test";
import assert from "node:assert/strict";
import {paypalWebhookPostbackBody} from "../supabase/functions/_shared/paypal-webhook-raw.ts";
const raw=' {  "id":"WH-0001",\n  "event_type" : "PAYMENT.CAPTURE.COMPLETED", "resource": { "id": "CAP123" } }';
const headers=new Headers({
  "paypal-auth-algo":"SHA256withRSA",
  "paypal-cert-url":"https://api-m.sandbox.paypal.com/v1/notifications/certs/TEST",
  "paypal-transmission-id":"TRANSMISSION-ID",
  "paypal-transmission-sig":"mock-only",
  "paypal-transmission-time":"2026-12-07T02:00:00Z",
});
test("postback transmits original event bytes not reformatted JSON",()=>{
  const body=paypalWebhookPostbackBody(raw,headers,"WH-TEST-ID");
  assert.ok(body.endsWith('"webhook_event":'+raw+"}"));
  const parsed=JSON.parse(body);
  assert.equal(parsed.webhook_event.id,"WH-0001");
  assert.equal(parsed.webhook_id,"WH-TEST-ID");
  assert.equal(parsed.transmission_id,"TRANSMISSION-ID");
});
test("missing headers, empty webhook id and invalid raw event fail closed",()=>{
  assert.throws(()=>paypalWebhookPostbackBody(raw,headers,""),/webhook_id_missing/);
  assert.throws(()=>paypalWebhookPostbackBody("[]",headers,"WH-ID"),/invalid_json/);
  assert.throws(()=>paypalWebhookPostbackBody("{bad",headers,"WH-ID"),/invalid_json/);
  const bad=new Headers(headers);bad.delete("paypal-transmission-sig");
  assert.throws(()=>paypalWebhookPostbackBody(raw,bad,"WH-ID"),/headers_invalid/);
});
