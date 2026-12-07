import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=(p)=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const checkout=read("supabase/functions/empresia-commerce/index.ts");
const webhook=read("supabase/functions/paypal-billing/index.ts");
const scope=read("supabase/functions/_shared/empresia-paypal-scope.ts");

test("PayPal merchant and seller binding uses only server secrets, not client input",()=>{
  assert.match(scope,/EMPRESIA_PAYPAL_PLATFORM_TENANT_ID/);
  assert.match(scope,/EMPRESIA_PAYPAL_MERCHANT_ID/);
  assert.match(checkout,/readEmpresiaPayPalScope/);
  assert.match(checkout,/requireEmpresiaPlatformTenant\(ownership,seller.id\)/);
  assert.match(checkout,/requireEmpresiaPlatformTenant\(ownership,order.seller_tenant_id\)/);
  assert.match(checkout,/\.eq\("id",ownership.platformTenantId\)/);
  assert.doesNotMatch(checkout,/input\.seller_tenant_id|input\.merchant_id/);
});
test("one-time checkout explicitly names merchant payee and checks PayPal get-order payee before charging",()=>{
  assert.match(checkout,/payee:\{merchant_id:ownership.merchantId\}/);
  assert.match(checkout,/requireEmpresiaPayee\(ownership,current\.purchase_units\?\.\[0\]\?\.payee\)/);
  assert.match(checkout,/requireEmpresiaPayee\(ownership,unit\?\.payee\)/);
  const checkIndex=checkout.indexOf("requireEmpresiaPayee(ownership,current.purchase_units?.[0]?.payee)");
  const captureIndex=checkout.indexOf('"/capture"');
  // Captures still happen only after PayPal GET status/amount/payee verification.
  assert.ok(checkIndex>0&&captureIndex>checkIndex);
});
test("PayPal signed webhook checks platform seller and verified external payee before recording",()=>{
  assert.match(webhook,/verifyPaypalWebhook\(payload, req\.headers, token\)/);
  assert.match(webhook,/requireEmpresiaPayee\(ownership,unit\?\.payee\)/);
  assert.match(webhook,/requireEmpresiaPlatformTenant\(ownership,tracked\.seller_tenant_id\)/);
  assert.match(webhook,/\.select\("id,amount_cents,paypal_order_id,seller_tenant_id"\)/);
  assert.match(webhook,/\.select\("id,offer_id,amount_cents,seller_tenant_id"\)/);
  assert.match(webhook,/empresia_confirm_checkout_capture/);
});
test("backend platform billing invoice validation needs service-only attestation, never user metadata",()=>{
  assert.match(scope,/collection_scope/);
  assert.match(scope,/issuer_type/);
  assert.match(scope,/subscription\.tenant_id!==invoice\.tenant_id/);
  assert.doesNotMatch(scope,/user_metadata/);
});
