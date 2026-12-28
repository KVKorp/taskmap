-- Коннектор Claude (MCP). Только добавляет: таблицы журнала и кодов удаления, одну функцию и права
-- для серверной роли. Таблица docs, её данные и правила доступа сайта не меняются.
-- Вставить целиком: Supabase → SQL Editor → New query → Run. Повторный запуск безопасен.

create table if not exists public.mcp_log (
  id bigint generated always as identity primary key,
  owner uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  batch uuid not null,                 -- одна команда Claude = один batch
  tool text not null,
  collection text not null,
  doc_id text not null,
  title text,
  op text not null,                    -- create | patch | move | upsert
  before jsonb,                        -- было (только изменённые поля)
  after jsonb,                         -- стало
  source text not null default 'claude-mcp',
  undone_at timestamptz
);
create index if not exists mcp_log_owner_at on public.mcp_log (owner, id desc);

create table if not exists public.mcp_delete_codes (
  code text primary key,
  owner uuid not null references auth.users (id) on delete cascade,
  targets jsonb not null,
  expires_at timestamptz not null
);

alter table public.mcp_log enable row level security;
alter table public.mcp_delete_codes enable row level security;
revoke all on public.mcp_log, public.mcp_delete_codes from anon, authenticated;
-- журнал можно читать под своим входом, менять его может только функция
drop policy if exists "own mcp log" on public.mcp_log;
create policy "own mcp log" on public.mcp_log for select to authenticated using (owner = auth.uid());
grant select on public.mcp_log to authenticated;

grant select, insert, update on public.docs to service_role;
grant select, insert, update on public.mcp_log to service_role;
grant select, insert, delete on public.mcp_delete_codes to service_role;

-- все правки одной команды и записи в журнал — в одной транзакции
create or replace function public.mcp_apply(p_owner uuid, p_tool text, p_ops jsonb, p_undoes uuid default null)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_batch uuid := gen_random_uuid();
  o jsonb; c text; i text; kind text; cur jsonb; was jsonb; now_ jsonb;
begin
  if p_undoes is not null then
    update public.mcp_log set undone_at = now() where owner = p_owner and batch = p_undoes and undone_at is null;
    if not found then raise exception 'already undone'; end if;
  end if;
  for o in select value from jsonb_array_elements(p_ops) loop
    kind := o->>'op'; c := o->>'collection'; i := o->>'id'; was := null;
    if kind = 'create' then
      insert into public.docs (owner, collection, id, data) values (p_owner, c, i, o->'data');
      now_ := o->'data';
    elsif kind = 'patch' then
      select data into cur from public.docs where owner = p_owner and collection = c and id = i for update;
      if not found then raise exception 'not found: %/%', c, i; end if;
      select coalesce(jsonb_object_agg(k, cur->k), '{}'::jsonb) into was from jsonb_object_keys(o->'patch') k;
      update public.docs set data = data || (o->'patch'), updated_at = now()
        where owner = p_owner and collection = c and id = i;
      now_ := o->'patch';
    elsif kind = 'move' then
      update public.docs set collection = o->>'to', updated_at = now()
        where owner = p_owner and collection = c and id = i;
      if not found then raise exception 'not found: %/%', c, i; end if;
      was := jsonb_build_object('collection', c); now_ := jsonb_build_object('collection', o->>'to');
    elsif kind = 'upsert' then
      select data into was from public.docs where owner = p_owner and collection = c and id = i;
      insert into public.docs (owner, collection, id, data) values (p_owner, c, i, o->'data')
        on conflict (owner, collection, id) do update set data = excluded.data, updated_at = now();
      now_ := o->'data';
    else
      raise exception 'unknown op %', kind;
    end if;
    insert into public.mcp_log (owner, batch, tool, collection, doc_id, title, op, before, after)
      values (p_owner, v_batch, p_tool, c, i, o->>'title', kind, was, now_);
  end loop;
  return v_batch;
end $$;
revoke execute on function public.mcp_apply(uuid, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.mcp_apply(uuid, text, jsonb, uuid) to service_role;
