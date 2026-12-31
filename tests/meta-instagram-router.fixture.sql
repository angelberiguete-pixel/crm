-- Isolated schema fixture only; do not run against production.
create role anon;
create role authenticated;
create role service_role bypassrls;
create table public.tenants(id uuid primary key,status text not null);
create table public.channels(id uuid primary key,tenant_id uuid references tenants(id),provider text,status text,external_account_id text,unique(tenant_id,id));
create table public.contacts(id uuid primary key default gen_random_uuid(),tenant_id uuid,display_name text,source text,status text,metadata jsonb,unique(tenant_id,id));
create table public.conversations(id uuid primary key default gen_random_uuid(),tenant_id uuid,channel_id uuid,contact_id uuid,external_thread_id text,status text,subject text,last_message_at timestamptz,unread_count integer,metadata jsonb,unique(tenant_id,channel_id,external_thread_id));
create table public.messages(id uuid primary key default gen_random_uuid(),tenant_id uuid,conversation_id uuid,direction text,sender_type text,sender_contact_id uuid,external_message_id text,message_type text,body text,status text,metadata jsonb,unique(tenant_id,conversation_id,external_message_id));
create table public.automation_events(tenant_id uuid,entity_type text,entity_id uuid,event_type text,idempotency_key text,mode text default 'live',status text default 'queued',processed_at timestamptz,last_error text);
-- Mimic generic CRM triggers that enqueue contact, lead and inbound message events.
create function fixture_contact_event() returns trigger language plpgsql as $$begin
insert into public.automation_events(tenant_id,entity_type,entity_id,event_type,idempotency_key)
values(new.tenant_id,'contact',new.id,'contact_created','contact_created:'||new.id), (new.tenant_id,'contact',new.id,'lead_created','lead_created:'||new.id);
return new;end;$$;
create trigger fixture_contact after insert on contacts for each row execute function fixture_contact_event();
create function fixture_message_event() returns trigger language plpgsql as $$begin
insert into public.automation_events(tenant_id,entity_type,entity_id,event_type,idempotency_key)
values(new.tenant_id,'message',new.id,'message_received','message_received:'||new.id);
return new;end;$$;
create trigger fixture_message after insert on messages for each row execute function fixture_message_event();
grant all on all tables in schema public to service_role;
