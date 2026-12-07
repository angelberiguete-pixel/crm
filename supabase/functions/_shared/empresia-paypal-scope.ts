/**
 * A fail-closed platform billing guard shared by Empresia's checkout and
 * PayPal webhook handlers. Does NOT authorize tenant businesses to receive
 * payments through Empresia's PayPal merchant.
 *
 * Both values must be configured by a trusted deploy operator using
 * server-only secrets; neither is ever read from user JSON or a PayPal event.
 */
export type EmpresiaPayPalScope={
  platformTenantId:string;
  merchantId:string;
  environment:"sandbox"|"live";
};

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const paypalMerchant=/^[A-Z0-9]{10,32}$/;

export function readEmpresiaPayPalScope(env:Record<string,string|undefined>):EmpresiaPayPalScope{
  const platformTenantId=env.EMPRESIA_PAYPAL_PLATFORM_TENANT_ID??"";
  const merchantId=env.EMPRESIA_PAYPAL_MERCHANT_ID??"";
  const environment=env.PAYPAL_ENVIRONMENT;
  if(!uuid.test(platformTenantId)||!paypalMerchant.test(merchantId)||
     (environment!=="sandbox"&&environment!=="live"))
    throw new Error("empresia_paypal_owner_not_verified");
  return {platformTenantId,merchantId,environment};
}

export function requireEmpresiaPlatformTenant(
  scope:EmpresiaPayPalScope,sellerTenantId:unknown
):void{
  if(typeof sellerTenantId!=="string"||sellerTenantId!==scope.platformTenantId)
    throw new Error("empresia_paypal_wrong_seller");
}

export function requireEmpresiaPayee(
  scope:EmpresiaPayPalScope,payee:unknown
):void{
  // PayPal's GET Order purchase_units[].payee.merchant_id, not payer.payer_id.
  // A missing payee is NOT evidence that the money goes to Empresia.
  if(!payee||typeof payee!=="object"||Array.isArray(payee)||
     (payee as Record<string,unknown>).merchant_id!==scope.merchantId)
    throw new Error("empresia_paypal_wrong_payee");
}

export function validateEmpresiaPlatformInvoice(input:{
  scope:EmpresiaPayPalScope;
  invoice:{
    tenant_id:unknown;subscription_id:unknown;provider:unknown;status:unknown;
    currency:unknown;total_cents:unknown;amount_due_cents:unknown;
    amount_paid_cents:unknown;metadata:unknown;
  };
  subscription:{id:unknown;tenant_id:unknown}|null;
}):boolean{
  const {scope,invoice,subscription}=input;
  // Platform subscription invoices are attached to the *customer* tenant,
  // not necessarily to Empresia's seller tenant. Match the subscription's
  // customer tenant; seller routing is checked independently at checkout.
  if(typeof invoice.tenant_id!=="string"||!uuid.test(invoice.tenant_id))
    throw new Error("empresia_paypal_invalid_invoice_tenant");
  if(typeof invoice.subscription_id!=="string"||!uuid.test(invoice.subscription_id)||
     !subscription||subscription.id!==invoice.subscription_id||
     subscription.tenant_id!==invoice.tenant_id)
    throw new Error("empresia_paypal_not_platform_subscription");
  if(invoice.status!=="open"||invoice.provider!=="manual"||invoice.currency!=="USD")
    throw new Error("empresia_paypal_invoice_not_eligible");
  const {total_cents:total,amount_due_cents:due,amount_paid_cents:paid}=invoice;
  if(typeof total!=="number"||typeof due!=="number"||typeof paid!=="number"||
     ![total,due,paid].every(Number.isSafeInteger)||
     total<=0||total!==due||paid!==0)
    throw new Error("empresia_paypal_invoice_not_unpaid");
  const meta=invoice.metadata;
  if(!meta||typeof meta!=="object"||Array.isArray(meta)||
    (meta as Record<string,unknown>).collection_scope!=="empresia_platform_subscription"||
    (meta as Record<string,unknown>).issuer_type!=="platform_server")
    throw new Error("empresia_paypal_invoice_issuer_not_verified");
  // Metadata is a secondary check; write permissions must be service-only.
  return true;
}

const LIVE_RETURN_ORIGIN="https://portal-empresia.vercel.app";

export function empresiaPayPalReturnOrigin(
  scope:EmpresiaPayPalScope,env:Record<string,string|undefined>
):string{
  if(scope.environment==="live")return LIVE_RETURN_ORIGIN;
  const raw=env.EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN??"";
  let parsed:URL;
  try{parsed=new URL(raw)}catch{throw new Error("empresia_paypal_qa_origin_required");}
  if(parsed.protocol!=="https:"||!parsed.hostname||parsed.username||parsed.password||
     parsed.origin===LIVE_RETURN_ORIGIN||parsed.port||
     parsed.search||parsed.hash||parsed.pathname!=="/")
    throw new Error("empresia_paypal_qa_origin_required");
  return parsed.origin;
}

export function isEmpresiaPayPalApprovalUrl(
  scope:EmpresiaPayPalScope,href:unknown
):href is string{
  if(typeof href!=="string")return false;
  try{
    const u=new URL(href);
    const expectedHost=scope.environment==="sandbox"
      ?"www.sandbox.paypal.com":"www.paypal.com";
    return u.protocol==="https:"&&u.hostname===expectedHost&&
      !u.username&&!u.password&&!u.port;
  }catch{return false;}
}
