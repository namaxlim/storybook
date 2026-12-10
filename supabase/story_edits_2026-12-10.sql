-- 말씀 고치기·지우기 (2026-12-10, 설계도에 없는 표)
-- 원칙 3(구술 원본은 고치지 않음)을 지키려고, 고친 글과 지움 표시는 책별로 따로 저장. stories 는 그대로.
-- 나중에 원고 단계에서 book_items.edited_text / revisions 로 옮겨 쓸 수 있음.
create table if not exists public.story_edits (
  book_id     uuid not null references public.books(id) on delete cascade,
  story_id    uuid not null references public.stories(id) on delete cascade,
  edited_text text,                          -- 비어 있으면 원래 말씀 그대로
  hidden      boolean not null default false, -- 지운 말씀 (되살릴 수 있음)
  edited_by   uuid references public.profiles(id),
  updated_at  timestamptz not null default now(),
  primary key (book_id, story_id)
);
create table if not exists public.story_revisions (
  id          uuid primary key default gen_random_uuid(),
  book_id     uuid not null references public.books(id) on delete cascade,
  story_id    uuid not null references public.stories(id) on delete cascade,
  before_text text,
  after_text  text,                           -- 비어 있으면 원래 말씀으로 되돌림
  reason      text,
  changed_by  uuid references public.profiles(id),
  created_at  timestamptz not null default now()
);
alter table public.story_edits enable row level security;
alter table public.story_revisions enable row level security;
create policy story_edits_select on public.story_edits for select using (public.is_book_member(book_id));
create policy story_edits_write on public.story_edits for all
  using (public.is_book_member(book_id, array['owner','editor']::public.member_role[]))
  with check (public.is_book_member(book_id, array['owner','editor']::public.member_role[])
              and exists (select 1 from public.stories s where s.id = story_id and public.can_see_person(s.person_id)));
create policy story_revisions_select on public.story_revisions for select using (public.is_book_member(book_id));
create policy story_revisions_insert on public.story_revisions for insert
  with check (changed_by = auth.uid() and public.is_book_member(book_id, array['owner','editor']::public.member_role[]));
grant select, insert, update, delete on public.story_edits to authenticated;
grant select, insert on public.story_revisions to authenticated;
