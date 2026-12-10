-- 말씀별 장 지정 (2026-12-10, 설계도에 없는 표)
-- 같은 말씀을 책마다 다른 장에 둘 수 있게 책+말씀 단위로 저장. chapter_id 가 비어 있으면 "장 미정".
-- 행이 없으면 그 말씀의 질문이 속한 장을 따름. 나중에 원고 단계에서 book_items 를 만들 때 기준이 됨.
create table if not exists public.story_chapters (
  book_id    uuid not null references public.books(id) on delete cascade,
  story_id   uuid not null references public.stories(id) on delete cascade,
  chapter_id uuid references public.chapters(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (book_id, story_id)
);
alter table public.story_chapters enable row level security;
create policy story_chapters_select on public.story_chapters for select using (public.is_book_member(book_id));
create policy story_chapters_write on public.story_chapters for all
  using (public.is_book_member(book_id, array['owner','editor']::public.member_role[]))
  with check (public.is_book_member(book_id, array['owner','editor']::public.member_role[])
              and exists (select 1 from public.stories s where s.id = story_id and public.can_see_person(s.person_id))
              and (chapter_id is null or exists (select 1 from public.chapters c where c.id = chapter_id and c.book_id = story_chapters.book_id)));
grant select, insert, update, delete on public.story_chapters to authenticated;
