# Коннектор Claude для трекера

Claude в приложении читает и меняет задачи напрямую. Сервер живёт в вашем же проекте Supabase
(Edge Function `mcp`), вход по вашей почте и паролю от трекера (OAuth). Ключи никуда вписывать не нужно:
ключ service role платформа сама передаёт функции.

**Адрес коннектора:** `https://dehnllakdcdiqajgayov.supabase.co/functions/v1/mcp`

## Установка (один раз)

**Уже сделано 30.12.2026:** шаги 2–7 (база, OAuth, функция). Вам остаются шаги 1, 9 и 10.
Остальные описаны на случай, если придётся ставить заново.

1. **Влейте pull request** в `main`. После этого на сайте появится страница подтверждения
   `https://kvkorp.github.io/taskmap/oauth-consent.html` (подождите пару минут).
2. **База.** Supabase → **SQL Editor** → **New query** → вставьте весь файл
   `supabase/migrations/20261228000000_mcp.sql` → **Run**. Должно быть «Success».
3. **Регистрация закрыта.** **Authentication → Sign In / Providers**: **Allow new users to sign up** выключено.
4. **Адрес сайта.** **Authentication → URL Configuration** → **Site URL**:
   `https://kvkorp.github.io/taskmap/` → **Save**.
5. **OAuth.** **Authentication → OAuth Server**: включите сервер, в **Authorization Path** впишите
   `/oauth-consent.html`, включите **Allow Dynamic OAuth Apps** (динамическая регистрация) → **Save**.
6. **Функция.** **Edge Functions → Deploy a new function → Via Editor**. Имя строго `mcp`.
   Удалите пример и вставьте весь файл `supabase/functions/mcp/index.ts` → **Deploy**.
7. В настройках функции `mcp` **выключите Verify JWT** (может называться «Verify JWT with legacy secret»)
   и сохраните. Без этого Claude не сможет начать вход.
8. **Проверка.** Откройте в браузере
   `https://dehnllakdcdiqajgayov.supabase.co/functions/v1/mcp/oauth-protected-resource`.
   Должен появиться короткий текст со словом `authorization_servers`.
9. **Claude.** На claude.ai: настройки → коннекторы (https://claude.ai/customize/connectors) →
   **Add** → **Add custom connector** → вставьте адрес коннектора → **Continue** → **Add** → **Connect**.
   Откроется страница трекера: войдите и нажмите **Разрешить**. Коннектор появится и в приложении на телефоне.
10. **Первая проверка на живых задачах.** Напишите Claude: «Создай задачу „Проверка коннектора“,
    потом откати это изменение». Задача мелькнёт на сайте и исчезнет.

Вместо шагов 6–7 можно из командной строки:
`npx supabase functions deploy mcp --project-ref dehnllakdcdiqajgayov --no-verify-jwt`

## Памятка

**Выключить**
- Только для Claude: в Claude, в списке коннекторов, **Remove**.
- Отозвать доступ: откройте `https://kvkorp.github.io/taskmap/oauth-consent.html` (без ничего в конце),
  войдите и нажмите **Отключить**. Выданные токены перестают работать сразу.
- Рубильник для всех: Supabase → **Edge Functions → Secrets**, добавьте `MCP_DISABLED` = `1`.
  Убрали секрет — снова работает. Из командной строки:
  `npx supabase secrets set MCP_DISABLED=1 --project-ref dehnllakdcdiqajgayov`
- Совсем: удалить функцию `mcp` и выключить **OAuth Server**.

**Сменить секрет.** Отдельного секрета в адресе нет. Чтобы выдать доступ заново, нажмите **Отключить**
(см. выше) и подключите коннектор ещё раз. Если пароль мог утечь, сначала смените его.

**Журнал**
- Попросите Claude: «покажи журнал изменений», «откати последнее».
- Или Supabase → **Table Editor → mcp_log**: время, инструмент, задача, `before` (было), `after` (стало).

**Удаление.** Claude сначала показывает, что удалится, и ждёт вашего «да». Задачи не стираются, а прячутся:
«верни задачу …». Личные задачи на это время переезжают в коллекцию `trash_personal`.

Совет: в настройках коннектора оставьте для `confirm_delete` режим, где Claude каждый раз спрашивает
разрешения. Тогда удаление подтверждается ещё и кнопкой, а не только словами в чате.

**Если что-то не так**
- Ошибка при подключении: проверьте шаг 8, имя функции и выключенный Verify JWT. Логи:
  **Edge Functions → mcp → Logs**.
- В проекте появился второй пользователь, и коннектор отвечает ошибкой: добавьте секрет
  `TASKMAP_OWNER_ID` с вашим ID из **Authentication → Users**.

## Поля для синхронизации и общий журнал
- **Жду от кого** появляется в карточке при статусе «Ожидаю ответ». Уходите из статуса, и имя очищается.
- **Ссылка** на документ, таблицу или канал (только `http` и `https`).
- **Проверено Claude**: дата последней сверки. Звёздочка в списке значит, что задачу меняли в один из следующих дней.
- **История изменений** в карточке: правки людей (с почтой вошедшего) и Claude. Claude видит их же
  (`get_change_log`, `source: site`). Записи с сайта ведутся с 01.01.2027; более ранние правки людей не сохранились.
- Журнал ведёт триггер `docs_history`. Отключить: `drop trigger docs_history on public.docs;`

Копия задач от 01.01.2027 лежит в таблице `docs_backup_20270101`.

## Что умеет и чего нет
Инструменты: `get_structure`, `list_tasks`, `get_task`, `create_task`, `update_task`, `complete_task`,
`request_delete`, `confirm_delete`, `restore_task`, `get_change_log`, `undo_change`.
Проекты из Google Таблицы только читаются. Привычки, стикеры на карте и файлы не подключены.
Картинки из описаний Claude не получает (вместо них «🖼 скриншот»), при правке описания они сохраняются.

## Для разработчика
Правила повторов, статусов направлений и начисления опыта повторяют `index.html`: меняете там,
поправьте и `supabase/functions/mcp/index.ts`. Проверка на локальной копии: `supabase/tests/e2e.mjs`.
