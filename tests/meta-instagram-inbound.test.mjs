import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {handleInstagramWebhook,normalizeInstagramTexts} from '../supabase/functions/meta-instagram-inbound/handler.ts';
const account='123456789012345',sender='987654321012345';
const secret='example-app-secret-for-tests-only',verifyToken='example-verify-token-for-tests-only',config={secret,verifyToken,accountId:account,enabled:true};
const message=(overrides={})=>({sender:{id:sender},recipient:{id:account},message:{mid:'ig.mid.123',text:'Consulta de ejemplo'},...overrides});
const body=(messages=[message()])=>JSON.stringify({object:'instagram',entry:[{id:account,messaging:messages}]});
const sign=raw=>'sha256='+createHmac('sha256',secret).update(raw).digest('hex');
const req=(raw,signature=sign(raw))=>new Request('https://example.invalid/webhook',{method:'POST',headers:{'x-hub-signature-256':signature},body:raw});
let routeCalls=[];
const route=async m=>{routeCalls.push(m);return 'stored'};
test('disabled unless explicit enablement, both adequate secrets and exactly one numeric account ID',async()=>{
 for(const invalid of [{...config,enabled:false},{...config,secret:''},{...config,verifyToken:'short'},{...config,accountId:undefined},{...config,accountId:'@business'},{...config,accountId:account+',111111111111111'}])assert.equal((await handleInstagramWebhook(req(body()),invalid,route)).status,503);
});
test('responds to exact callback token only and never routes GET',async()=>{
 const challenge=token=>new Request('https://example.invalid/webhook?hub.mode=subscribe&hub.challenge=test123&hub.verify_token='+token);
 let r=await handleInstagramWebhook(challenge(verifyToken),config,route);assert.equal(r.status,200);assert.equal(await r.text(),'test123');
 assert.equal((await handleInstagramWebhook(challenge('wrong'),config,route)).status,403);
 assert.equal(routeCalls.length,0);
});
test('routes HMAC verified text; tampering, unsigned, wrong secret rejected',async()=>{
 routeCalls=[];let raw=body();assert.equal((await handleInstagramWebhook(req(raw),config,route)).status,200);assert.deepEqual(routeCalls,[{accountId:account,senderId:sender,messageId:'ig.mid.123',body:'Consulta de ejemplo'}]);
 for(const bad of [req(raw,''),req(raw+' ',sign(raw)),req(raw,sign('other'))])assert.equal((await handleInstagramWebhook(bad,config,route)).status,401);
 assert.equal(routeCalls.length,1);
});
test('dedupes batch, rejects mismatched account, own echo, self, missing sender and non-text',()=>{
 const rows=[message(),message(),message({recipient:{id:'111111111111111'}}),message({sender:{id:account}}),message({sender:{id:'bad'}}),message({message:{mid:'echo',text:'echo',is_echo:true}}),message({message:{mid:'self',text:'self',is_self:true}}),message({message:{mid:'img',attachments:[{type:'image'}]}})];
 assert.equal(normalizeInstagramTexts(JSON.parse(body(rows))).length,1);
 assert.deepEqual(normalizeInstagramTexts({object:'page',entry:JSON.parse(body()).entry}),[]);
});
test('preserves retry semantics and returns no internal detail or route status',async()=>{
 for(const status of ['stored','duplicate','unverified_route','invalid_message']){let r=await handleInstagramWebhook(req(body()),config,async()=>status);assert.equal(r.status,200);assert.equal(await r.text(),'received')}
 let r=await handleInstagramWebhook(req(body()),config,async()=>{throw Error('private db detail')});assert.equal(r.status,503);assert.equal(await r.text(),'retry_later');
});
test('bounds stream size and invalid signed JSON',async()=>{
 assert.equal((await handleInstagramWebhook(req('x'.repeat(262145)),config,route)).status,413);
 assert.equal((await handleInstagramWebhook(req('{bad'),config,route)).status,400);
 assert.equal((await handleInstagramWebhook(new Request('https://example.invalid',{method:'PUT'}),config,route)).status,405);
});

test('a signed webhook for another account cannot reach the database router',async()=>{
 const other='111111111111111';
 const foreign={id:other,messaging:[message({recipient:{id:other},message:{mid:'foreign.123',text:'Other company'}})]};
 const own={id:account,messaging:[message()]};
 const seen=[];
 const fakeRouter=async m=>{seen.push(m);return 'stored'};
 const onlyForeign=JSON.stringify({object:'instagram',entry:[foreign]});
 const mixed=JSON.stringify({object:'instagram',entry:[foreign,own]});
 let r=await handleInstagramWebhook(req(onlyForeign),config,fakeRouter);
 assert.equal(r.status,200);assert.equal(await r.text(),'received');assert.deepEqual(seen,[]);
 r=await handleInstagramWebhook(req(mixed),config,fakeRouter);
 assert.equal(r.status,200);assert.equal(await r.text(),'received');assert.equal(seen.length,1);assert.equal(seen[0].accountId,account);
});
