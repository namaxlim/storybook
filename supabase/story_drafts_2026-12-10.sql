-- 받아쓰는 중인 말씀 임시저장 (설계도 외). 사람·책·질문(또는 사진)별 한 줄, 저장하면 지움.
create table if not exists story_drafts (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  draft_key  text not null,
  book_id    uuid not null references books(id) on delete cascade,
  body       text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, draft_key)
);
alter table story_drafts enable row level security;
drop policy if exists story_drafts_own on story_drafts;
create policy story_drafts_own on story_drafts for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and (is_book_member(book_id) or is_book_elder(book_id)));
grant select, insert, update, delete on story_drafts to authenticated;
