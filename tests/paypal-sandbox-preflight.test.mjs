import test from "node:test";
import assert from "node:assert/strict";
import {validateSandboxPreflightEnvironment,paypalSandboxPreflight} from "../scripts/paypal-sandbox-preflight.mjs";

const env={
  PAYPAL_SANDBOX_PREFLIGHT_ENABLED:"true",PAYPAL_ENVIRONMENT:"sandbox",
  PAYPAL_CLIENT_ID:"FAKE_SANDBOX_TEST_CLIENT",PAYPAL_CLIENT_SECRET:"FAKE_TEST_SECRET",
  PAYPAL_WEBHOOK_ID:"WH-TEST-001",
  EMPRESIA_PAYPAL_PLATFORM_TENANT_ID:"a2f3cdb1-e4ec-4002-b9d4-a7867d733a1f",
  EMPRESIA_PAYPAL_MERCHANT_ID:"PAYPALSELLER01",
  EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN:"https://empresia-qa.example.com",
  PAYPAL_SANDBOX_SUPABASE_URL:"https://paypalsandboxxyz.supabase.co",
};
test("preflight is opt-in and rejects production database, URLs and live credentials",()=>{
  assert.throws(()=>validateSandboxPreflightEnvironment({}),/disabled/);
  assert.throws(()=>validateSandboxPreflightEnvironment({...env,PAYPAL_ENVIRONMENT:"live"}),/disabled/);
  assert.throws(()=>validateSandboxPreflightEnvironment({...env,PAYPAL_SANDBOX_SUPABASE_URL:
    "https://ygipjqgyreeahslzorik.supabase.co"}),/production/);
  assert.throws(()=>validateSandboxPreflightEnvironment({...env,EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN:
    "https://portal-empresia.vercel.app"}),/production/);
});
test("mocked provider verifies OAuth and QA webhook but never claims buyer payment",async()=>{
  let calls=[];
  const fetcher=async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith("/oauth2/token"))return new Response(JSON.stringify({access_token:"TEST_ONLY"}),{status:200});
    if(url.endsWith("/webhooks/WH-TEST-001"))return new Response(JSON.stringify({
      id:"WH-TEST-001",url:env.PAYPAL_SANDBOX_SUPABASE_URL+"/functions/v1/paypal-billing",
      event_types:["PAYMENT.CAPTURE.COMPLETED","BILLING.SUBSCRIPTION.ACTIVATED","PAYMENT.SALE.COMPLETED"].map(name=>({name}))
    }),{status:200});
    throw Error("unexpected call");
  };
  const result=await paypalSandboxPreflight(env,fetcher);
  assert.equal(calls.length,2);
  assert.equal(result.webhook_on_qa,true);
  assert.equal(result.buyer_capture_executed,false);
  assert.equal(result.merchant_account_verified,false);
});
