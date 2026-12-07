/**
 * Preserve the exact PayPal webhook_event JSON sent over the wire when
 * using PayPal's server-side verify-webhook-signature endpoint.
 * JSON.parse() + JSON.stringify() changes whitespace/key serialization
 * and is not a safe substitute for the original signed payload.
 */
export function paypalWebhookPostbackBody(
  rawEvent:string,headers:Headers,webhookId:string
):string{
  if(typeof rawEvent!=="string"||rawEvent.length===0||
     new TextEncoder().encode(rawEvent).length>262144)
    throw new Error("paypal_webhook_raw_size_invalid");
  let parsed:unknown;
  try{parsed=JSON.parse(rawEvent)}catch{throw new Error("paypal_webhook_invalid_json");}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))
    throw new Error("paypal_webhook_invalid_json");
  const names={
    auth_algo:"paypal-auth-algo",
    cert_url:"paypal-cert-url",
    transmission_id:"paypal-transmission-id",
    transmission_sig:"paypal-transmission-sig",
    transmission_time:"paypal-transmission-time"
  } as const;
  if(typeof webhookId!=="string"||!webhookId.trim())
    throw new Error("paypal_webhook_id_missing");
  const fields:string[]=[];
  for(const [key,name] of Object.entries(names)){
    const value=headers.get(name);
    if(!value||value.length>4096)throw new Error("paypal_webhook_headers_invalid");
    fields.push(JSON.stringify(key)+":"+JSON.stringify(value));
  }
  fields.push('"webhook_id":'+JSON.stringify(webhookId));
  fields.push('"webhook_event":'+rawEvent);
  return "{"+fields.join(",")+"}";
}
