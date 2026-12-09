-- =====================================================================
-- AI 책 분석 + 맞춤 질문 (2026-12-09)
-- 지우는 문장 없음. 표 1개 추가, 질문 출처에 'ai' 값 1개 추가만 합니다.
-- Supabase 대시보드 → SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

-- 1) 질문 출처에 "AI 추천" 추가 (가족이 AI 추천 질문을 [질문 목록에 넣기] 했을 때 표시)
alter type question_source add value if not exists 'ai';

-- 2) AI 분석 기록: 책 한 권을 분석할 때마다 한 줄
create table if not exists ai_runs (
  id             uuid primary key default gen_random_uuid(),
  book_id        uuid not null references books(id) on delete cascade,
  person_id      uuid references people(id) on delete set null,   -- 질문 대상 어르신
  status         text not null default 'running' check (status in ('running','done','error')),
  model          text,
  skill_version  text,
  story_count    int,
  photo_count    int,
  result         jsonb,          -- 요약·인물·연표·사진 설명·빈칸·추천 질문
  error          text,
  input_tokens   int,
  output_tokens  int,
  created_by     uuid not null default auth.uid() references profiles(id),
  created_at     timestamptz not null default now(),
  finished_at    timestamptz
);
create index if not exists ai_runs_book_idx on ai_runs (book_id, created_at desc);

alter table ai_runs enable row level security;
-- 책 가족은 누구나 보기, 주인·편집 가족만 만들고(함수가 그 사람 권한으로 결과를 기록) 고침
create policy ai_runs_select on ai_runs for select using (is_book_member(book_id));
create policy ai_runs_insert on ai_runs for insert
  with check (created_by = auth.uid() and is_book_member(book_id, array['owner','editor']::member_role[]));
create policy ai_runs_update on ai_runs for update
  using (created_by = auth.uid() and is_book_member(book_id, array['owner','editor']::member_role[]));

grant select, insert, update on ai_runs to authenticated;
