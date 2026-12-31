// Receive-only Instagram webhook, bound to one verified account per app secret. No Graph sends, customer automation or credentials in client code.
export type IncomingText = {accountId:string;senderId:string;messageId:string;body:string};
type Router=(message:IncomingText)=>Promise<'stored'|'duplicate'|'unverified_route'|'invalid_message'>;
const MAX_BYTES=262144;
const idPattern=/^[0-9]{6,30}$/;
const rec=(v:unknown):Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)?v as Record<string,unknown>:{};
const arr=(v:unknown):unknown[]=>Array.isArray(v)?v:[];
const str=(v:unknown):string=>typeof v==='string'?v:'';
const response=(status:number,body:string)=>new Response(body,{status,headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});
const enc=new TextEncoder();
function same(a:string,b:string){const x=enc.encode(a),y=enc.encode(b);if(x.length!==y.length)return false;let diff=0;for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0}
async function validSignature(raw:Uint8Array,signature:string,secret:string){
 if(!/^sha256=[0-9a-f]{64}$/.test(signature))return false;
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const body=new Uint8Array(raw.byteLength);body.set(raw);
 const mac=new Uint8Array(await crypto.subtle.sign('HMAC',key,body));
 return same(signature,'sha256='+Array.from(mac,b=>b.toString(16).padStart(2,'0')).join(''));
}
export function normalizeInstagramTexts(payload:unknown):IncomingText[]{
 const root=rec(payload);if(root.object!=='instagram')return [];
 const result=new Map<string,IncomingText>();
 for(const e of arr(root.entry).slice(0,100)){
  const entry=rec(e),accountId=str(entry.id);
  if(!idPattern.test(accountId))continue;
  for(const f of arr(entry.messaging).slice(0,100)){
   const messageEvent=rec(f),msg=rec(messageEvent.message),senderId=str(rec(messageEvent.sender).id),recipientId=str(rec(messageEvent.recipient).id),messageId=str(msg.mid),body=str(msg.text).trim();
   // Reject sender echoes, self events, missing/mismatched recipients, non-text and unsupported event shapes.
   if(msg.is_echo===true||msg.is_self===true||messageEvent.is_echo===true||senderId===accountId||recipientId!==accountId||!idPattern.test(senderId)||messageId.length<3||messageId.length>256||body.length===0||body.length>4000)continue;
   const key=accountId+':'+messageId;
   if(!result.has(key))result.set(key,{accountId,senderId,messageId,body});
  }
 }
 return [...result.values()];
}
async function boundedBody(request:Request):Promise<Uint8Array|null>{
 const length=request.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BYTES))return null;
 if(!request.body)return null;
 const reader=request.body.getReader();let total=0;const chunks:Uint8Array[]=[];
 try{
  while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>MAX_BYTES){try{await reader.cancel()}catch{}return null}chunks.push(value)}
  if(total<2)return null;
  const raw=new Uint8Array(total);let offset=0;for(const chunk of chunks){raw.set(chunk,offset);offset+=chunk.byteLength}return raw;
 }finally{reader.releaseLock()}
}
export async function handleInstagramWebhook(request:Request,config:{secret?:string;verifyToken?:string;accountId?:string;enabled:boolean},route:Router){
 const secret=config.secret,token=config.verifyToken,accountId=config.accountId;
 if(!config.enabled||!secret||!token||!accountId||!idPattern.test(accountId)||secret.length<16||token.length<16)return response(503,'not_configured');
 if(request.method==='GET'){
  const url=new URL(request.url),challenge=url.searchParams.get('hub.challenge')??'';
  return url.searchParams.get('hub.mode')==='subscribe'&&same(token,url.searchParams.get('hub.verify_token')??'')&&challenge.length>0&&challenge.length<=200?response(200,challenge):response(403,'unauthorized');
 }
 if(request.method!=='POST')return response(405,'method_not_allowed');
 const signature=request.headers.get('x-hub-signature-256')??'';
 if(!/^sha256=[0-9a-f]{64}$/.test(signature))return response(401,'invalid_signature');
 let raw:Uint8Array|null;try{raw=await boundedBody(request)}catch{return response(400,'invalid_body')}
 if(!raw)return response(413,'invalid_size');
 if(!await validSignature(raw,signature,secret))return response(401,'invalid_signature');
 let payload:unknown;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw))}catch{return response(400,'invalid_json')}
 for(const message of normalizeInstagramTexts(payload)){
  // A valid app signature is not a grant to route messages for other accounts.
  if(message.accountId!==accountId)continue;
  try{const result=await route(message);if(!['stored','duplicate','unverified_route','invalid_message'].includes(result))return response(503,'retry_later')}catch{return response(503,'retry_later')}
 }
 // Do not expose whether a recipient belongs to a customer; failures retry idempotently.
 return response(200,'received');
}
