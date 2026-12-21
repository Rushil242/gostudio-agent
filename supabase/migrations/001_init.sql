-- GoStudio schema: profiles, conversations, turns, assets, credit ledger.
-- Security model: users can only READ their own rows (RLS). Every write goes through the
-- server's service role. Credits change only inside the functions at the bottom.

create table public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  credits    int  not null default 0 check (credits >= 0),
  created_at timestamptz not null default now()
);

create table public.conversations (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users(id) on delete cascade,
  fal_conversation_id text unique,
  title               text not null default 'New chat' check (char_length(title) <= 120),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table public.turns (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  fal_response_id text unique,
  prompt          text not null check (char_length(prompt) <= 4000),
  status          text not null default 'running'
                  check (status in ('running', 'waiting', 'done', 'failed', 'cancelled')),
  view            jsonb,          -- last trimmed snapshot, so history renders without calling fal
  hold            int not null default 0,
  cost            int,
  created_at      timestamptz not null default now()
);
-- One active turn per user: stops parallel tabs from double-spending a hold.
create unique index one_active_turn on public.turns (user_id) where status in ('running', 'waiting');

create table public.assets (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete cascade,
  turn_id         uuid references public.turns(id) on delete set null,
  kind            text not null check (kind in ('image', 'video', 'audio', 'upload')),
  url             text not null,
  mime            text,
  fal_artifact_id text unique,
  prompt_used     text,
  created_at      timestamptz not null default now()
);

-- Append-only. unique(reason, ref) makes every credit event idempotent (no double grants).
create table public.credit_ledger (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  delta      int  not null,
  reason     text not null check (reason in ('signup', 'hold', 'settle', 'purchase')),
  ref        text not null,
  created_at timestamptz not null default now(),
  unique (reason, ref)
);

create index on public.conversations (user_id, updated_at desc);
create index on public.turns (conversation_id, created_at);
create index on public.assets (user_id, created_at desc);

-- RLS: read own rows only. No insert/update/delete policies exist, so browsers cannot write.
do $$
declare t text;
begin
  foreach t in array array['profiles', 'conversations', 'turns', 'assets', 'credit_ledger'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
    execute format('create policy own_rows on public.%I for select to authenticated using (%s = auth.uid())',
                   t, case when t = 'profiles' then 'id' else 'user_id' end);
  end loop;
end $$;

-- New user: profile + one-time signup grant (the ledger's unique key blocks a second grant).
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, credits) values (new.id, 100);
  insert into public.credit_ledger (user_id, delta, reason, ref) values (new.id, 100, 'signup', new.id::text);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Start a turn: hold up to p_max_hold credits atomically. Raises if the balance is below p_min.
create function public.start_turn(p_user uuid, p_conversation uuid, p_prompt text, p_min int, p_max_hold int)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_hold int; v_turn uuid;
begin
  select least(credits, p_max_hold) into v_hold from public.profiles where id = p_user for update;
  if v_hold is null or v_hold < p_min then raise exception 'insufficient_credits'; end if;
  if not exists (select 1 from public.conversations where id = p_conversation and user_id = p_user) then
    raise exception 'not_found';
  end if;
  insert into public.turns (user_id, conversation_id, prompt, hold)
    values (p_user, p_conversation, p_prompt, v_hold) returning id into v_turn;
  update public.profiles set credits = credits - v_hold where id = p_user;
  insert into public.credit_ledger (user_id, delta, reason, ref) values (p_user, -v_hold, 'hold', v_turn::text);
  return v_turn;
end $$;

-- Finish a turn: charge the real cost, give back the rest of the hold. Safe to call twice.
create function public.settle_turn(p_turn uuid, p_cost int, p_status text)
returns int language plpgsql security definer set search_path = '' as $$
declare t public.turns; v_balance int; v_charge int;
begin
  select * into t from public.turns where id = p_turn for update;
  if t.id is null or t.status not in ('running', 'waiting') then return null; end if;
  select credits into v_balance from public.profiles where id = t.user_id for update;
  -- Never charge more than hold + balance: if fal spent beyond that, we absorb it.
  v_charge := least(greatest(p_cost, 0), t.hold + v_balance);
  update public.profiles set credits = credits + t.hold - v_charge where id = t.user_id;
  insert into public.credit_ledger (user_id, delta, reason, ref)
    values (t.user_id, t.hold - v_charge, 'settle', p_turn::text);
  update public.turns set status = p_status, cost = v_charge where id = p_turn;
  return v_charge;
end $$;

-- Paid credits: only the server calls this, after verifying the Stripe webhook signature.
create function public.add_purchase(p_user uuid, p_session text, p_amount int)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into public.credit_ledger (user_id, delta, reason, ref)
    values (p_user, p_amount, 'purchase', p_session) on conflict do nothing;
  if not found then return false; end if;
  update public.profiles set credits = credits + p_amount where id = p_user;
  return true;
end $$;

-- Only the server (service_role) may run the credit functions.
revoke execute on function public.start_turn, public.settle_turn, public.add_purchase, public.handle_new_user
  from public, anon, authenticated;
grant execute on function public.start_turn, public.settle_turn, public.add_purchase to service_role;
