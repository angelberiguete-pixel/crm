import {test} from "node:test";
import assert from "node:assert/strict";
import {
  readEmpresiaPayPalScope,requireEmpresiaPlatformTenant,requireEmpresiaPayee,
  validateEmpresiaPlatformInvoice,empresiaPayPalReturnOrigin,isEmpresiaPayPalApprovalUrl
} from "../supabase/functions/_shared/empresia-paypal-scope.ts";

const tenant="a2f3cdb1-e4ec-4002-b9d4-a7867d733a1f";
const foreign="123e4567-e89b-42d3-a456-426614174000";
const merchant="PAYPALSELLER01";
const env={EMPRESIA_PAYPAL_PLATFORM_TENANT_ID:tenant,EMPRESIA_PAYPAL_MERCHANT_ID:merchant,PAYPAL_ENVIRONMENT:"sandbox"};
const scope=readEmpresiaPayPalScope(env);
const invoice={tenant_id:tenant,subscription_id:"123e4567-e89b-42d3-a456-426614174002",provider:"manual",
  status:"open",currency:"USD",total_cents:19700,amount_due_cents:19700,amount_paid_cents:0,
  metadata:{collection_scope:"empresia_platform_subscription",issuer_type:"platform_server"}};
const subscription={id:invoice.subscription_id,tenant_id:tenant};

test("merchant and platform tenant must be configured by server, never inferred",()=>{
  assert.deepEqual(scope,{platformTenantId:tenant,merchantId:merchant,environment:"sandbox"});
  for(const key of ["EMPRESIA_PAYPAL_PLATFORM_TENANT_ID","EMPRESIA_PAYPAL_MERCHANT_ID","PAYPAL_ENVIRONMENT"])
    assert.throws(()=>readEmpresiaPayPalScope({...env,[key]:""}),/owner_not_verified/);
  assert.throws(()=>readEmpresiaPayPalScope({...env,PAYPAL_ENVIRONMENT:"mock"}),/owner_not_verified/);
});
test("an unrelated Family Power seller cannot be routed to platform merchant",()=>{
  requireEmpresiaPlatformTenant(scope,tenant);
  assert.throws(()=>requireEmpresiaPlatformTenant(scope,foreign),/wrong_seller/);
  assert.throws(()=>requireEmpresiaPlatformTenant(scope,undefined),/wrong_seller/);
});
test("PayPal payee is confirmed by provider, not the logged-in payer",()=>{
  requireEmpresiaPayee(scope,{merchant_id:merchant});
  for(const x of [undefined,{},null,{merchant_id:"OTHERSELLER123"},{payer_id:merchant},{merchant_id:foreign}])
    assert.throws(()=>requireEmpresiaPayee(scope,x),/wrong_payee/);
});
test("platform invoice requires exact subscription binding, attested issuer and unpaid USD",()=>{
  assert.equal(validateEmpresiaPlatformInvoice({scope,invoice,subscription}),true);
  // A client tenant can owe Empresia a platform subscription; the invoice
  // belongs to that client, while the seller scope is checked separately.
  assert.equal(validateEmpresiaPlatformInvoice({
    scope,invoice:{...invoice,tenant_id:foreign},
    subscription:{...subscription,tenant_id:foreign}
  }),true);
  const invalid=[
    {tenant_id:foreign},
    {subscription_id:null},
    {provider:"paypal"},
    {status:"paid"},
    {currency:"DOP"},
    {total_cents:19699},
    {amount_due_cents:0},
    {amount_paid_cents:1},
    {metadata:{}},
    {metadata:{collection_scope:"empresia_platform_subscription"}}
  ];
  for(const changes of invalid)
    assert.throws(()=>validateEmpresiaPlatformInvoice({scope,invoice:{...invoice,...changes},subscription}));
  assert.throws(()=>validateEmpresiaPlatformInvoice({scope,invoice,subscription:{...subscription,tenant_id:foreign}}));
});

test("sandbox redirects cannot return to the production Empresia portal",()=>{
  const staging="https://empresia-qa.example.org";
  assert.equal(empresiaPayPalReturnOrigin(scope,{
    EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN:staging
  }),staging);
  for(const url of ["","http://localhost:3000","https://portal-empresia.vercel.app",
    "https://user:password@empresia-qa.example.org","https://empresia-qa.example.org/path"])
    assert.throws(()=>empresiaPayPalReturnOrigin(scope,{
      EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN:url
    }),/qa_origin_required/);
  assert.equal(empresiaPayPalReturnOrigin({...scope,environment:"live"},{}),
    "https://portal-empresia.vercel.app");
});
test("sandbox approval links are restricted to the real PayPal sandbox host",()=>{
  assert.equal(isEmpresiaPayPalApprovalUrl(scope,"https://www.sandbox.paypal.com/checkoutnow?token=123"),true);
  assert.equal(isEmpresiaPayPalApprovalUrl(scope,"https://www.paypal.com/checkoutnow?token=123"),false);
  for(const v of ["http://www.sandbox.paypal.com","https://www.sandbox.paypal.com.evil.com",null])
    assert.equal(isEmpresiaPayPalApprovalUrl(scope,v),false);
  assert.equal(isEmpresiaPayPalApprovalUrl({...scope,environment:"live"},
    "https://www.paypal.com/checkoutnow?token=123"),true);
});
