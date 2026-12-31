-- Instagram receive-only pilot: routes are platform-controlled and disabled by default.
-- No activation, tokens, outbound sends, or AI inference in this migration.
create table public.meta_instagram_routes (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 channel_id uuid not null,
 account_id text not null unique check(account_id ~ '^[0-9]{6,30}$'),
 verified_at timestamptz not null,
 verified_reference text not null check(length(btrim(verified_reference)) between 8 and 200),
 is_enabled boolean not null default false,
 route_mode text not null default 'pilot' check(route_mode in ('pilot','active')),
 test_sender_id text check(test_sender_id ~ '^[0-9]{6,30}$' and test_sender_id<>account_id),
 created_at timestamptz not null default now(),
 foreign key(tenant_id,channel_id) references public.channels(tenant_id,id) on delete cascade,
 unique(tenant_id,channel_id),
 check(not is_enabled or route_mode='active' or test_sender_id is not null)
);
alter table public.meta_instagram_routes enable row level security;
revoke all on public.meta_instagram_routes from PUBLIC,anon,authenticated;
grant select,insert,update on public.meta_instagram_routes to service_role;

create table public.meta_instagram_inbound_receipts (
 id bigint generated always as identity primary key,
 tenant_id uuid not null,
 channel_id uuid not null,
 account_id text not null,
 external_message_id text not null check(length(external_message_id) between 3 and 256),
 created_at timestamptz not null default now(),
 foreign key(tenant_id,channel_id) references public.channels(tenant_id,id) on delete cascade,
 unique(account_id,external_message_id)
);
alter table public.meta_instagram_inbound_receipts enable row level security;
revoke all on public.meta_instagram_inbound_receipts from PUBLIC,anon,authenticated;
grant select,insert on public.meta_instagram_inbound_receipts to service_role;

-- Provider identities are scoped to the verified channel, not usernames/phone numbers or mutable contact metadata.
create table public.meta_instagram_contact_identities (
 tenant_id uuid not null,
 channel_id uuid not null,
 sender_id text not null check(sender_id ~ '^[0-9]{6,30}$'),
 contact_id uuid not null,
 primary key(tenant_id,channel_id,sender_id),
 foreign key(tenant_id,channel_id) references public.channels(tenant_id,id) on delete cascade,
 foreign key(tenant_id,contact_id) references public.contacts(tenant_id,id) on delete cascade
);
alter table public.meta_instagram_contact_identities enable row level security;
revoke all on public.meta_instagram_contact_identities from PUBLIC,anon,authenticated;
grant select,insert on public.meta_instagram_contact_identities to service_role;

create function public.ingest_verified_instagram_text(
 p_account_id text,p_sender_id text,p_message_id text,p_body text
) returns text language plpgsql security invoker set search_path=''
as $$
declare
 v_route record;
 v_receipt bigint;
 v_contact uuid;
 v_new_contact boolean:=false;
 v_conversation uuid;
 v_message uuid;
begin
 if p_account_id is null or p_account_id !~ '^[0-9]{6,30}$'
    or p_sender_id is null or p_sender_id !~ '^[0-9]{6,30}$' or p_sender_id=p_account_id
    or p_message_id is null or length(p_message_id) not between 3 and 256
    or p_body is null or length(btrim(p_body)) not between 1 and 4000
 then return 'invalid_message'; end if;

 select r.tenant_id,r.channel_id,r.route_mode into v_route
 from public.meta_instagram_routes r
 join public.channels ch on ch.id=r.channel_id and ch.tenant_id=r.tenant_id
 join public.tenants t on t.id=r.tenant_id
 where r.account_id=p_account_id and r.is_enabled and t.status='active'
   and ch.provider='instagram' and ch.external_account_id=r.account_id
   and ((r.route_mode='pilot' and r.test_sender_id=p_sender_id and ch.status in ('disconnected','connected'))
    or (r.route_mode='active' and ch.status='connected'))
 limit 1 for share of r,ch,t;
 if v_route.tenant_id is null then return 'unverified_route'; end if;

 insert into public.meta_instagram_inbound_receipts(tenant_id,channel_id,account_id,external_message_id)
 values(v_route.tenant_id,v_route.channel_id,p_account_id,p_message_id)
 on conflict(account_id,external_message_id) do nothing returning id into v_receipt;
 if v_receipt is null then return 'duplicate'; end if;

 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_route.tenant_id::text||':'||v_route.channel_id::text||':'||p_sender_id,0));
 select i.contact_id into v_contact from public.meta_instagram_contact_identities i
 where i.tenant_id=v_route.tenant_id and i.channel_id=v_route.channel_id and i.sender_id=p_sender_id;
 if v_contact is null then
  insert into public.contacts(tenant_id,display_name,source,status,metadata)
  values(v_route.tenant_id,'Contacto Instagram','instagram','lead',pg_catalog.jsonb_build_object('source','meta_instagram_verified','consent','not_verified','requires_human',true))
  returning id into v_contact;
  v_new_contact:=true;
  insert into public.meta_instagram_contact_identities(tenant_id,channel_id,sender_id,contact_id)
  values(v_route.tenant_id,v_route.channel_id,p_sender_id,v_contact);
 end if;

 insert into public.conversations(tenant_id,channel_id,contact_id,external_thread_id,status,subject,last_message_at,unread_count,metadata)
 values(v_route.tenant_id,v_route.channel_id,v_contact,'ig:'||p_sender_id,'open','Instagram DM',now(),1,pg_catalog.jsonb_build_object('origin','meta_instagram_verified','requires_human',true))
 on conflict(tenant_id,channel_id,external_thread_id) do update set
  status='open',last_message_at=now(),unread_count=public.conversations.unread_count+1,
  contact_id=coalesce(public.conversations.contact_id,excluded.contact_id),metadata=public.conversations.metadata||excluded.metadata
 where public.conversations.contact_id is null or public.conversations.contact_id=excluded.contact_id
 returning id into v_conversation;
 if v_conversation is null then raise exception 'instagram_conversation_identity_conflict'; end if;

 insert into public.messages(tenant_id,conversation_id,direction,sender_type,sender_contact_id,external_message_id,message_type,body,status,metadata)
 values(v_route.tenant_id,v_conversation,'inbound','contact',v_contact,p_message_id,'text',btrim(p_body),'received',
  pg_catalog.jsonb_build_object('provider','instagram','provider_adapter','meta_instagram_login','account_id',p_account_id,'requires_human',true,'route_mode',v_route.route_mode))
 returning id into v_message;

 -- Existing generic INSERT triggers enqueue live events. Hold only the events created
 -- by these exact inserts, inside the same transaction, before any worker can see them.
 -- Retain audit history; never modify other contacts' or tenants' events.
 update public.automation_events set status='skipped',processed_at=now(),last_error='instagram_receive_only_manual_review'
 where tenant_id=v_route.tenant_id and status='queued' and mode='live'
 and ((entity_type='message' and entity_id=v_message and event_type='message_received' and idempotency_key='message_received:'||v_message::text)
   or (v_new_contact and entity_type='contact' and entity_id=v_contact and event_type in ('contact_created','lead_created') and idempotency_key=event_type||':'||v_contact::text));
 if exists(select 1 from public.automation_events e where e.tenant_id=v_route.tenant_id and e.mode='live' and e.status='queued'
   and ((e.entity_type='message' and e.entity_id=v_message) or (v_new_contact and e.entity_type='contact' and e.entity_id=v_contact)))
 then raise exception 'instagram_unexpected_live_automation_event'; end if;
 return 'stored';
end;
$$;
revoke all on function public.ingest_verified_instagram_text(text,text,text,text) from PUBLIC,anon,authenticated;
grant execute on function public.ingest_verified_instagram_text(text,text,text,text) to service_role;
comment on function public.ingest_verified_instagram_text(text,text,text,text) is
 'Receive-only, signature-verified server entrypoint. Pilot accepts only the verified test sender; explicitly activated routes accept real inbound and hold CRM automation events.';
