// Read-only, opt-in REAL PayPal Sandbox preflight. Makes no orders or charges.
// Run ONLY in a dedicated non-production QA environment with sandbox secrets.
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";

const api="https://api-m.sandbox.paypal.com";
const production="https://ygipjqgyreeahslzorik.supabase.co";
const productionReturn="https://portal-empresia.vercel.app";
const required=["PAYPAL_CLIENT_ID","PAYPAL_CLIENT_SECRET","PAYPAL_WEBHOOK_ID",
  "EMPRESIA_PAYPAL_PLATFORM_TENANT_ID","EMPRESIA_PAYPAL_MERCHANT_ID",
  "EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN","PAYPAL_SANDBOX_SUPABASE_URL"];

export function validateSandboxPreflightEnvironment(env){
  if(env.PAYPAL_SANDBOX_PREFLIGHT_ENABLED!=="true"||
    env.PAYPAL_ENVIRONMENT!=="sandbox")
    throw new Error("sandbox_preflight_disabled");
  for(const key of required)
    if(typeof env[key]!=="string"||!env[key].trim())
      throw new Error("sandbox_config_incomplete:"+key);
  let db,redirect;
  try{db=new URL(env.PAYPAL_SANDBOX_SUPABASE_URL);
      redirect=new URL(env.EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN)}
  catch{throw new Error("qa_urls_invalid");}
  if(db.protocol!=="https:"||db.origin===production||
     !/^[a-z0-9-]+\.supabase\.co$/.test(db.hostname)||
     db.pathname!=="/"||db.search||db.hash||
     redirect.protocol!=="https:"||redirect.origin===productionReturn||
     redirect.pathname!=="/"||redirect.search||redirect.hash)
    throw new Error("production_or_invalid_qa_target");
  if(!/^[A-Z0-9]{10,32}$/.test(env.EMPRESIA_PAYPAL_MERCHANT_ID)||
     !/^[a-f0-9-]{36}$/i.test(env.EMPRESIA_PAYPAL_PLATFORM_TENANT_ID))
    throw new Error("merchant_or_tenant_not_verified");
  return {webhookId:env.PAYPAL_WEBHOOK_ID,db:db.origin};
}

export async function paypalSandboxPreflight(env,fetcher=fetch){
  const cfg=validateSandboxPreflightEnvironment(env);
  const basic=Buffer.from(env.PAYPAL_CLIENT_ID+":"+env.PAYPAL_CLIENT_SECRET).toString("base64");
  const tokenResponse=await fetcher(api+"/v1/oauth2/token",{
    method:"POST",headers:{Authorization:"Basic "+basic,
      "Content-Type":"application/x-www-form-urlencoded"},
    body:"grant_type=client_credentials",redirect:"error"
  });
  if(!tokenResponse.ok)throw new Error("sandbox_auth_failed");
  const auth=await tokenResponse.json();
  if(typeof auth.access_token!=="string"||!auth.access_token)
    throw new Error("sandbox_token_invalid");
  const webhook=await fetcher(api+"/v1/notifications/webhooks/"+encodeURIComponent(cfg.webhookId),{
    headers:{Authorization:"Bearer "+auth.access_token,Accept:"application/json"},
    redirect:"error"
  });
  if(!webhook.ok)throw new Error("sandbox_webhook_lookup_failed");
  const details=await webhook.json();
  const expected=cfg.db+"/functions/v1/paypal-billing";
  if(details.id!==cfg.webhookId||details.url!==expected)
    throw new Error("webhook_does_not_target_qa");
  const events=new Set((details.event_types??[]).map(e=>e.name));
  for(const name of ["PAYMENT.CAPTURE.COMPLETED","BILLING.SUBSCRIPTION.ACTIVATED",
    "PAYMENT.SALE.COMPLETED"])
    if(!events.has(name))throw new Error("webhook_subscription_missing:"+name);
  // The provider must still confirm the merchant ID in the Sandbox business
  // account; OAuth alone doesn't prove the payee merchant ID in captures.
  return {sandbox_api_authenticated:true,webhook_on_qa:true,
    event_subscriptions_verified:true,merchant_account_verified:false,
    buyer_capture_executed:false,payment_reconciled:false};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  paypalSandboxPreflight(process.env).then(r=>{
    console.log(JSON.stringify(r,null,2));
  }).catch(e=>{
    console.error("Empresia PayPal Sandbox preflight failed:",e.message);
    process.exitCode=1;
  });
}
