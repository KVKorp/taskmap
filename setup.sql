-- Настройка базы для трекера задач. Вставить целиком в Supabase: SQL Editor → New query → Run.

create table if not exists public.docs (
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  collection text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (owner, collection, id)
);

-- каждый видит и меняет только свои записи, без входа не видно ничего
alter table public.docs enable row level security;
drop policy if exists "own docs" on public.docs;
create policy "own docs" on public.docs for all to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());
revoke all on public.docs from anon;
grant select, insert, update, delete on public.docs to authenticated;

create or replace function public.doc_update(c text, i text, patch jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update public.docs set data = data || patch, updated_at = now()
  where owner = auth.uid() and collection = c and id = i;
  if not found then raise exception 'not found'; end if;
end $$;
revoke execute on function public.doc_update(text, text, jsonb) from public, anon;
grant execute on function public.doc_update(text, text, jsonb) to authenticated;
