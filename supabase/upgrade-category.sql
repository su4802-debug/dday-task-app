-- =====================================================================
--  대분류 (업데이트) — Supabase SQL Editor 에 붙여 넣고 Run
--  업무에 대분류(큰 업무) 이름 칸을 추가합니다. 같은 이름끼리 대시보드에서 한 묶음으로 보입니다.
--  여러 번 실행해도 안전합니다.
-- =====================================================================
alter table public.tasks add column if not exists category text not null default '';
create index if not exists tasks_category_idx on public.tasks(category);
notify pgrst, 'reload schema';
select 'OK — 대분류 준비 완료' as result;
