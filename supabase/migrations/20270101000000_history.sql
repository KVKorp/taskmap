-- Журнал всех правок: то, что меняют на сайте, тоже попадает в mcp_log.
-- Только добавляет: колонку author в журнале, одну функцию и триггер на docs. Данные не меняются.
-- Триггер не может помешать сохранению: любая ошибка журнала гасится.
-- Убрать: drop trigger docs_history on public.docs;

alter table public.mcp_log add column if not exists author text;
create index if not exists mcp_log_doc on public.mcp_log (owner, doc_id, id desc);

create or replace function public.docs_history()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  r public.docs; kind text; was jsonb; now_ jsonb;
begin
  begin
    /* правки коннектора записывает сама mcp_apply, они идут под service_role */
    if coalesce(auth.role(), '') = 'service_role' then return null; end if;
    if tg_op = 'DELETE' then r := old; kind := 'delete'; was := old.data;
    elsif tg_op = 'INSERT' then r := new; kind := 'create'; now_ := new.data;
    else
      r := new; kind := 'patch';
      /* порядок, цвет и отметка «обновлено» сами по себе в журнал не идут */
      select jsonb_object_agg(k, old.data->k), jsonb_object_agg(k, new.data->k) into was, now_
        from (select jsonb_object_keys(old.data) k union select jsonb_object_keys(new.data)) keys
        where (old.data->k) is distinct from (new.data->k) and k not in ('order', 'color', 'updated');
      if now_ is null then return null; end if;
    end if;
    if r.collection not in ('tasks', 'projects', 'personal', 'notes') then return null; end if;
    insert into public.mcp_log (owner, batch, tool, collection, doc_id, title, op, before, after, source, author)
      values (r.owner, gen_random_uuid(), 'site', r.collection, r.id, coalesce(r.data->>'title', left(r.data->>'text', 60)),
        kind, was, now_, 'site', auth.jwt()->>'email');
  exception when others then
    raise warning 'docs_history: %', sqlerrm;
  end;
  return null;
end $$;
revoke execute on function public.docs_history() from public, anon, authenticated;

create or replace trigger docs_history after insert or update or delete on public.docs
  for each row execute function public.docs_history();
