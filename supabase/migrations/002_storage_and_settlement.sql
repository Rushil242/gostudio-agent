-- 002: durable media storage + exact cost settlement.
-- Why: fal reports a generation's real cost about a minute after it finishes, so a turn now
-- finishes first (status) and is settled later (cost) by the cron job. Generated files are
-- copied into our own private bucket, so history never depends on fal's URLs staying alive.

alter table public.assets add column storage_path text;  -- our copy, in the private "media" bucket

-- Private bucket. No storage policies: browsers get short-lived signed URLs from our server only.
insert into storage.buckets (id, name, public) values ('media', 'media', false)
  on conflict (id) do nothing;

-- Settle once per turn (cost is null until settled). p_status is optional so the cron job can
-- settle a turn that has already finished without touching its status.
drop function if exists public.settle_turn(uuid, int, text);
create function public.settle_turn(p_turn uuid, p_cost int, p_status text default null)
returns int language plpgsql security definer set search_path = '' as $$
declare t public.turns; v_balance int; v_charge int;
begin
  select * into t from public.turns where id = p_turn for update;
  if t.id is null or t.cost is not null then return null; end if;
  select credits into v_balance from public.profiles where id = t.user_id for update;
  -- Never charge more than hold + balance: if fal spent beyond that, we absorb it.
  v_charge := least(greatest(p_cost, 0), t.hold + v_balance);
  update public.profiles set credits = credits + t.hold - v_charge where id = t.user_id;
  insert into public.credit_ledger (user_id, delta, reason, ref)
    values (t.user_id, t.hold - v_charge, 'settle', p_turn::text);
  update public.turns set cost = v_charge, status = coalesce(p_status, status) where id = p_turn;
  return v_charge;
end $$;
revoke execute on function public.settle_turn from public, anon, authenticated;
grant execute on function public.settle_turn to service_role;

create index on public.turns (status) where cost is null;  -- the cron job's "unsettled" scan
