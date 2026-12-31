import {createClient} from "npm:@supabase/supabase-js@2.116.0";
import {handleInstagramWebhook} from "./handler.ts";
Deno.serve(async request => {
 const config={enabled:Deno.env.get('META_INSTAGRAM_INBOUND_ENABLED')==='true',
  secret:Deno.env.get('META_INSTAGRAM_APP_SECRET'),verifyToken:Deno.env.get('META_INSTAGRAM_VERIFY_TOKEN'),
  accountId:Deno.env.get('META_INSTAGRAM_ACCOUNT_ID')};
 return handleInstagramWebhook(request,config,async message=>{
  const url=Deno.env.get('SUPABASE_URL'),key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if(!url||!key)throw Error('database_unavailable');
  const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await db.rpc('ingest_verified_instagram_text',{p_account_id:message.accountId,p_sender_id:message.senderId,p_message_id:message.messageId,p_body:message.body});
  if(error)throw Error('ingest_unavailable');
  return data;
 });
});
