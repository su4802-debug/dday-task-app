-- =====================================================================
--  세부 업무 (업데이트) — Supabase SQL Editor 에 붙여 넣고 Run
--  · 업무 하나에 세부 업무 여러 개 (각각 마감일·담당자·진행률)
--  · 세부 업무가 있으면: 업무 진행률 = 세부 업무 평균, 작업자 진행률 = 자기 세부 업무 평균
--  여러 번 실행해도 안전합니다. (upgrade-all.sql 다음에 실행)
-- =====================================================================
create table if not exists public.subtasks (
  id         text primary key default public.new_id('S'),
  task_id    text not null references public.tasks(id) on delete cascade,
  sort       int  not null default 0,
  title      text not null,
  due        date,
  worker_id  text references public.workers(id) on delete set null,   -- null = 작업자 전체 공통
  progress   int  not null default 0,
  status     text not null default '대기',
  done_at    date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint subtasks_progress_chk check (progress between 0 and 100),
  constraint subtasks_status_chk check (status in ('대기', '진행중', '보류', '완료'))
);
create index if not exists subtasks_task_idx on public.subtasks(task_id, sort);
alter table public.subtasks enable row level security;
drop policy if exists admin_all on public.subtasks;
create policy admin_all on public.subtasks for all to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.subtasks from anon;
grant select, insert, update, delete on public.subtasks to authenticated;
alter table public.reports add column if not exists subs jsonb not null default '[]';

-- 작업자 진행률을 자기 세부 업무(배정 + 공통) 평균으로 맞춤
create or replace function public.sync_task_subs(p_task text) returns void language plpgsql security definer set search_path = public
as $$
declare w workers; n int; a int; d boolean; g boolean;
begin
  for w in select * from workers where task_id = p_task loop
    select count(*), round(avg(progress))::int, bool_and(status = '완료'), bool_or(progress > 0 or status <> '대기')
      into n, a, d, g from subtasks where task_id = p_task and (worker_id is null or worker_id = w.id);
    continue when n = 0;
    update workers set progress = case when d then 100 else a end,
           status = case when d then '완료' when w.status = '보류' then '보류' when g then '진행중' else '대기' end,
           done_at = case when d then coalesce(done_at, kst_today()) else null end
     where id = w.id and (progress, status) is distinct from (case when d then 100 else a end,
           case when d then '완료' when w.status = '보류' then '보류' when g then '진행중' else '대기' end);
  end loop;
end $$;

-- 업무 집계: 세부 업무가 있으면 세부 업무 기준
create or replace function public.recalc_task(p_task text) returns void language plpgsql security definer set search_path = public
as $$
declare
  n int; avgp int; mx date; st text; sn int; savg int; sst text;
  lr_name text; lr_at timestamptz; lr_txt text;
begin
  select count(*), round(avg(progress))::int, max(expected) into n, avgp, mx from workers where task_id = p_task;
  if n = 0 then return; end if;
  select case
           when bool_and(status = '완료') then '완료'
           when bool_or(status in ('진행중', '완료') or progress > 0) then '진행중'
           when bool_or(status = '보류') then '보류'
           else '대기' end
    into st from workers where task_id = p_task;
  select count(*), round(avg(progress))::int,
         case when bool_and(status = '완료') then '완료' when bool_or(status in ('진행중', '완료') or progress > 0) then '진행중'
              when bool_or(status = '보류') then '보류' else '대기' end
    into sn, savg, sst from subtasks where task_id = p_task;
  if sn > 0 then avgp := savg; st := sst; end if;
  select name, last_report_at, last_report into lr_name, lr_at, lr_txt
    from workers where task_id = p_task and last_report_at is not null
    order by last_report_at desc limit 1;
  update tasks set
    progress       = case when st = '완료' then 100 else avgp end,
    status         = st,
    expected       = coalesce(mx, expected),
    done_at        = case when st = '완료' then coalesce(done_at, kst_today()) else null end,
    last_report_at = coalesce(lr_at, last_report_at),
    last_report    = case when lr_at is not null then lr_name || ': ' || lr_txt else last_report end,
    updated_at     = now()
  where id = p_task;
end $$;

create or replace function public.trg_subtasks_recalc() returns trigger language plpgsql security definer set search_path = public
as $$
declare tid text := coalesce(new.task_id, old.task_id);
begin
  perform sync_task_subs(tid);
  perform recalc_task(tid);
  return null;
end $$;
drop trigger if exists subtasks_recalc on public.subtasks;
create trigger subtasks_recalc after insert or update or delete on public.subtasks
  for each row execute function public.trg_subtasks_recalc();

-- 관리자: 세부 업무 저장 (업무 저장 직후 호출) p_subs = [{id?, title, due, worker(이름|''), progress?}]
create or replace function public.admin_save_subtasks(p_task text, p_subs jsonb) returns int language plpgsql security definer set search_path = public
as $$
declare it jsonb; keep text[] := '{}'; v_id text; n int := 0; v_w text; v_pg int; v_title text;
begin
  perform require_admin();
  if not exists (select 1 from tasks where id = p_task) then raise exception '업무를 찾을 수 없습니다.'; end if;
  for it in select * from jsonb_array_elements(coalesce(p_subs, '[]')) loop
    v_title := btrim(coalesce(it ->> 'title', ''));
    continue when v_title = '';
    n := n + 1;
    v_w := null;
    if coalesce(it ->> 'worker', '') <> '' then
      select id into v_w from workers where task_id = p_task and name = it ->> 'worker';
      if v_w is null then raise exception '세부 업무 "%"의 담당자(%)가 작업자 목록에 없습니다.', v_title, it ->> 'worker'; end if;
    end if;
    v_pg := case when nullif(it ->> 'progress', '') is null then null else greatest(0, least(100, (it ->> 'progress')::numeric::int)) end;
    v_id := null;
    if nullif(it ->> 'id', '') is not null then
      update subtasks set sort = n, title = v_title, due = nullif(it ->> 'due', '')::date, worker_id = v_w,
             progress = coalesce(v_pg, progress),
             status = case when coalesce(v_pg, progress) = 100 then '완료' when coalesce(v_pg, progress) > 0 then '진행중' else '대기' end,
             done_at = case when coalesce(v_pg, progress) = 100 then coalesce(done_at, kst_today()) else null end, updated_at = now()
       where id = it ->> 'id' and task_id = p_task returning id into v_id;
    end if;
    if v_id is null then
      insert into subtasks(task_id, sort, title, due, worker_id, progress, status, done_at)
        values (p_task, n, v_title, nullif(it ->> 'due', '')::date, v_w, coalesce(v_pg, 0),
                case when coalesce(v_pg, 0) = 100 then '완료' when coalesce(v_pg, 0) > 0 then '진행중' else '대기' end,
                case when coalesce(v_pg, 0) = 100 then kst_today() end)
        returning id into v_id;
    end if;
    keep := keep || v_id;
  end loop;
  delete from subtasks where task_id = p_task and not (id = any(keep));
  if n = 0 then perform recalc_task(p_task); end if;   -- 세부 업무를 모두 뺐으면 작업자 기준으로 되돌림
  return n;
end $$;

-- 관리자 완료 체크: 세부 업무도 함께 완료/해제
create or replace function public.admin_complete(p_task text, p_done boolean, p_worker text default null)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform require_admin();
  update workers set
    status   = case when p_done then '완료' else '진행중' end,
    progress = case when p_done then 100 else progress end,
    done_at  = case when p_done then coalesce(done_at, kst_today()) else null end
  where task_id = p_task and (p_worker is null or p_worker = '' or id = p_worker);
  if p_done then
    update subtasks set progress = 100, status = '완료', done_at = coalesce(done_at, kst_today()), updated_at = now()
     where task_id = p_task and status <> '완료'
       and (p_worker is null or p_worker = '' or worker_id = p_worker or (worker_id is null and not exists
            (select 1 from workers x where x.task_id = p_task and x.id <> p_worker and x.status <> '완료')));
  end if;
end $$;

-- 메일 발송기: 메일에 넣을 세부 업무
create or replace function public.mailer_subtasks(p_ids text[]) returns json language sql stable security definer set search_path = public
as $$ select coalesce(json_object_agg(task_id, subs), '{}'::json) from (
        select s.task_id, json_agg(json_build_object('title', s.title, 'due', s.due, 'dday', s.due - kst_today(), 'progress', s.progress,
                 'status', s.status, 'who', coalesce(w.name, '')) order by s.sort) subs
          from subtasks s left join workers w on w.id = s.worker_id where s.task_id = any(p_ids) group by s.task_id) x $$;

-- 보고 저장: 세부 업무 진행률 포함
drop function if exists public.report_submit(text, int, text, date, text, text[]);
create or replace function public.report_submit(p_token text, p_progress int, p_status text, p_expected date, p_content text, p_photos text[] default null, p_subs jsonb default null)
returns json language plpgsql security definer set search_path = public
as $$
declare w workers; t tasks; v_content text := btrim(coalesce(p_content, '')); v_status text; v_pg int; v_photos text[] := coalesce(p_photos, '{}'); ph text;
        it jsonb; s subtasks; v_sp int; v_snap jsonb := '[]'; n_mine int; avg_mine int; all_done boolean;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{32}$' then raise exception '유효하지 않은 링크입니다.'; end if;
  if length(v_content) < 1 then raise exception '진행 내용을 입력하세요.'; end if;
  if length(v_content) > 2000 then raise exception '진행 내용은 2,000자 이내로 입력하세요.'; end if;
  v_status := case when p_status in ('진행중', '보류', '완료') then p_status else '진행중' end;
  v_pg := greatest(0, least(100, coalesce(p_progress, 0)));
  if v_status = '완료' then v_pg := 100; end if;

  select * into w from workers where token = p_token for update;
  if not found then raise exception '유효하지 않은 링크입니다.'; end if;
  if w.status = '완료' then raise exception '이미 완료 보고한 작업입니다.'; end if;
  if w.last_report_at is not null and w.last_report_at > now() - interval '10 seconds' then
    raise exception '방금 보고가 접수되었습니다. 잠시 후 다시 시도하세요.';
  end if;
  select * into t from tasks where id = w.task_id;
  -- 사진: 이 작업자가 받은 업로드 허가(ticket) 폴더의 파일만, 최대 5장
  if cardinality(v_photos) > 5 then raise exception '사진은 최대 5장까지 첨부할 수 있습니다.'; end if;
  foreach ph in array v_photos loop
    if ph !~ '^u/[0-9a-f]{32}/[0-9a-f-]{36}\.(jpg|png|webp)$'
       or not exists (select 1 from photo_tickets pt where pt.id = split_part(ph, '/', 2) and pt.worker_id = w.id) then
      raise exception '사진 정보가 올바르지 않습니다. 다시 첨부해 주세요.';
    end if;
  end loop;

  -- 세부 업무: 내 것(나에게 배정 또는 전체 공통)만 진행률 반영 → 내 진행률은 세부 업무 평균
  if p_subs is not null and jsonb_typeof(p_subs) = 'array' then
    for it in select * from jsonb_array_elements(p_subs) loop
      select * into s from subtasks where id = it ->> 'id' and task_id = t.id for update;
      if not found then raise exception '세부 업무 정보가 올바르지 않습니다. 새로고침 후 다시 시도하세요.'; end if;
      if s.worker_id is not null and s.worker_id <> w.id then raise exception '다른 작업자의 세부 업무는 바꿀 수 없습니다: %', s.title; end if;
      v_sp := greatest(0, least(100, coalesce((it ->> 'progress')::numeric::int, s.progress)));
      if v_sp <> s.progress then
        update subtasks set progress = v_sp, status = case when v_sp = 100 then '완료' when v_sp > 0 then '진행중' else '대기' end,
               done_at = case when v_sp = 100 then coalesce(done_at, kst_today()) else null end, updated_at = now()
         where id = s.id;
        v_snap := v_snap || jsonb_build_object('title', s.title, 'prev', s.progress, 'progress', v_sp);
      end if;
    end loop;
  end if;
  select count(*), round(avg(progress))::int, bool_and(status = '완료') into n_mine, avg_mine, all_done
    from subtasks where task_id = t.id and (worker_id is null or worker_id = w.id);
  if n_mine > 0 then
    v_pg := avg_mine;
    v_status := case when all_done then '완료' when v_status = '보류' then '보류' else '진행중' end;
    if v_status = '완료' then v_pg := 100; end if;
  end if;

  insert into reports(task_id, task_title, worker_id, worker_name, prev_progress, progress, status, expected, content, photos, subs)
    values (t.id, t.title, w.id, w.name, w.progress, v_pg, v_status, p_expected, v_content, v_photos, v_snap);
  update workers set progress = v_pg, status = v_status, expected = coalesce(p_expected, expected),
         done_at = case when v_status = '완료' then kst_today() else null end,
         last_report_at = now(), last_report = v_content
   where id = w.id;                                   -- → 트리거가 업무 집계, 전원 완료면 완료 메일

  select * into t from tasks where id = w.task_id;
  if t.status <> '완료' and setting('notifyOnReport') = 'Y' and setting('adminEmail') <> '' then
    perform enqueue_('report_admin', t.id, w.id, setting('adminEmail'),
      jsonb_build_object('prev', w.progress, 'progress', v_pg, 'status', v_status,
                         'expected', coalesce(p_expected, w.expected), 'content', v_content, 'photos', to_jsonb(v_photos), 'subs', v_snap));
  end if;
  return report_load(p_token);
end $$;

create or replace function public.report_load(p_token text) returns json language plpgsql stable security definer set search_path = public
as $$
declare w workers; t tasks;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{32}$' then raise exception '유효하지 않은 링크입니다. 관리자에게 문의하세요.'; end if;
  select * into w from workers where token = p_token;
  if not found then raise exception '유효하지 않은 링크입니다. 관리자에게 문의하세요.'; end if;
  select * into t from tasks where id = w.task_id;
  return json_build_object(
    'isTest', t.is_test,
    'task', json_build_object('title', t.title, 'desc', t.description, 'due', t.due, 'dday', t.due - kst_today(),
                              'progress', t.progress, 'status', t.status, 'doneDate', t.done_at),
    'me', json_build_object('name', w.name, 'progress', w.progress, 'status', w.status, 'expected', w.expected,
                            'doneDate', w.done_at, 'lastReportAt', fmt_ts(w.last_report_at)),
    'team', (select json_agg(json_build_object('name', x.name, 'progress', x.progress, 'status', x.status,
                     'expected', x.expected, 'lastReportAt', fmt_ts(x.last_report_at), 'me', x.id = w.id)
                     order by x.sort, x.created_at)
               from workers x where x.task_id = t.id),
    'reports', coalesce((select json_agg(r) from (
                 select id, fmt_ts(at) as at, worker_name as owner, prev_progress as "prevProgress", progress, status, expected, content, photos, photos_deleted as "photosDeleted",
                        (worker_id = w.id) as mine, fmt_ts(edited_at) as "editedAt", subs
                   from reports where task_id = t.id order by at desc limit 300) r), '[]'::json),
    'subtasks', coalesce((select json_agg(json_build_object('id', s.id, 'title', s.title, 'due', s.due, 'dday', s.due - kst_today(),
                     'progress', s.progress, 'status', s.status, 'who', coalesce(x.name, ''), 'mine', (s.worker_id is null or s.worker_id = w.id))
                     order by s.sort, s.created_at)
               from subtasks s left join workers x on x.id = s.worker_id where s.task_id = t.id), '[]'::json),
    'portal', (select token from people where pkey = person_key(w.name, w.email, w.phone)),
    'senderName', coalesce(nullif(setting('senderName'), ''), '업무알림')
  );
end $$;

create or replace function public.portal_load(p_token text) returns json language plpgsql security definer set search_path = public
as $$
declare p people;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{32}$' then raise exception '유효하지 않은 링크입니다. 관리자에게 문의하세요.'; end if;
  select * into p from people where token = p_token;
  if not found then raise exception '유효하지 않은 링크입니다. 관리자에게 새 링크를 요청하세요.'; end if;
  update people set last_seen = now() where id = p.id;
  return json_build_object(
    'name', p.name,
    'today', kst_today(),
    'senderName', coalesce(nullif(setting('senderName'), ''), '업무알림'),
    'tasks', coalesce((select json_agg(x order by x.done, x.importance desc, x.priority nulls last, x.dday) from (
      select t.title, t.description as "desc", t.due, t.due - kst_today() as dday, t.is_test as "isTest",
             t.importance, t.priority, t.progress as "teamProgress", t.status as "teamStatus",
             w.token, w.progress, w.status, w.expected, w.done_at as "doneDate", fmt_ts(w.last_report_at) as "lastReportAt", w.last_report as "lastReport",
             (w.status = '완료') as done,
             (select count(*) from workers x where x.task_id = t.id)::int as "teamSize",
             (select count(*) from subtasks s where s.task_id = t.id and (s.worker_id is null or s.worker_id = w.id))::int as "subTotal",
             (select count(*) from subtasks s where s.task_id = t.id and (s.worker_id is null or s.worker_id = w.id) and s.status = '완료')::int as "subDone",
             (select json_build_object('title', s.title, 'dday', s.due - kst_today()) from subtasks s
               where s.task_id = t.id and (s.worker_id is null or s.worker_id = w.id) and s.status <> '완료' and s.due is not null
               order by s.due limit 1) as "nextSub",
             (select string_agg(x.name || ' ' || x.progress || '%' || case when x.status = '완료' then '✓' else '' end, ' · ' order by x.sort)
                from workers x where x.task_id = t.id and x.id <> w.id) as others
        from workers w join tasks t on t.id = w.task_id
       where person_key(w.name, w.email, w.phone) = p.pkey
         and (w.status <> '완료' or coalesce(w.done_at, kst_today()) >= kst_today() - 60)) x), '[]'::json)
  );
end $$;

revoke execute on function public.sync_task_subs(text), public.trg_subtasks_recalc(), public.admin_save_subtasks(text, jsonb),
  public.mailer_subtasks(text[]), public.report_submit(text, int, text, date, text, text[], jsonb), public.report_load(text),
  public.portal_load(text), public.admin_complete(text, boolean, text) from public, anon, authenticated;
grant execute on function public.report_submit(text, int, text, date, text, text[], jsonb), public.report_load(text), public.portal_load(text) to anon, authenticated;
grant execute on function public.admin_save_subtasks(text, jsonb), public.admin_complete(text, boolean, text) to authenticated;
grant execute on function public.mailer_subtasks(text[]) to service_role;

notify pgrst, 'reload schema';
select 'OK — 세부 업무 준비 완료' as result;
