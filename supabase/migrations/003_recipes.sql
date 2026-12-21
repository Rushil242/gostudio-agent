-- Saved recipes: a named instruction a user reruns in one click (e.g. "Product photo on white").
-- fal skills are shared by the whole fal account (one key serves every user), so per-user
-- recipes live here instead. Same rules as every other table: users read their own rows;
-- only the server (service role) writes, after checking the user and the limits.
create table public.recipes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 40),
  text       text not null check (char_length(text) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index on public.recipes (user_id, created_at);

alter table public.recipes enable row level security;
revoke insert, update, delete on public.recipes from anon, authenticated;
create policy "own recipes" on public.recipes for select to authenticated using (user_id = auth.uid());
