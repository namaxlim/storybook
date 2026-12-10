-- =====================================================================
-- 이야기책 데이터베이스 (데이타베이스_설계도 2026-12-09 기준)
-- Supabase(PostgreSQL) SQL Editor 에 통째로 붙여넣고 한 번 실행하세요.
-- =====================================================================
-- 설계도와 다른 점 (베타용, 표시해 둠)
--  * photos.storage_path 추가: 구글 드라이브 연결 전까지 원본을 Supabase Storage 에 보관.
--    drive_file_id 는 드라이브 연결 후 채우므로 지금은 비워 둘 수 있음(UQ 는 유지).
--  * people.login_email 추가: 가족이 어르신 로그인 이메일을 미리 적어 두면, 어르신이 처음 이메일 링크로
--    로그인할 때 people.profile_id 가 자동으로 연결됨 (설계도 검토사항 ④, 어르신 직접 로그인).
--  * enum 값은 영어 코드로 두고 화면에서 한국어로 보여 줌 (아래 주석에 대응표).
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- enum ----------
create type book_purpose      as enum ('autobiography','couple','photo','food','memorial','other');      -- 자서전·부부 이야기·사진 이야기·음식 이야기·추모집·기타
create type book_status       as enum ('collecting','editing','reviewing','confirmed','published');     -- 모으는 중→다듬는 중→확인 중→확정→출판됨
create type chapter_status    as enum ('collecting','editing','reviewing','confirmed');                 -- 모으는 중→다듬는 중→확인 중→확정
create type member_role       as enum ('owner','editor','viewer');                                      -- 주인·편집·보기
create type book_person_role  as enum ('main','co_main','appearing');                                   -- 주인공·공동 주인공·등장인물
create type question_source   as enum ('blueprint','followup','photo','family');                        -- 설계도·이어 묻기·사진·가족 추가
create type question_status   as enum ('pending','asked','answered','skipped');                         -- 대기·여쭘·답변됨·건너뜀
create type photo_link_status as enum ('ok','missing');                                                 -- 정상·원본 없음
create type item_type         as enum ('story','photo','family_text');                                  -- 이야기·사진·가족이 쓴 글
create type layout_hint       as enum ('full','half','inline');                                         -- 전면·반면·본문 속
create type revision_source   as enum ('ai_draft','family_edit','elder_feedback','paper_proof');        -- AI 초안·가족 수정·어르신 말씀 반영·종이 교정지 반영
create type approval_decision as enum ('ok','revise','exclude');                                        -- 좋음·수정 요청·제외

-- ---------- 사람 ----------
create table profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  email        text,
  phone        text,
  created_at   timestamptz not null default now()
);

create table people (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null,
  default_honorific   text not null default '',
  birth_year          int,
  hometown            text,
  deceased_on         date,
  profile_id          uuid references profiles(id) on delete set null,
  login_email         text,                    -- 어르신 로그인용 이메일 (설계도에 없는 칼럼)
  created_by          uuid not null default auth.uid() references profiles(id),
  created_at          timestamptz not null default now()
);

-- ---------- 책 ----------
create table books (
  id               uuid primary key default gen_random_uuid(),
  title            text not null,
  subtitle         text,
  purpose          book_purpose not null default 'autobiography',
  status           book_status  not null default 'collecting',
  target_date      date,
  target_reason    text,
  template_id      text not null default 'basic',
  drive_folder_id  text,
  owner_id         uuid not null default auth.uid() references profiles(id),
  created_at       timestamptz not null default now()
);

create table book_members (
  book_id    uuid references books(id) on delete cascade,
  profile_id uuid references profiles(id) on delete cascade,
  role       member_role not null default 'editor',
  relation   text,
  created_at timestamptz not null default now(),
  primary key (book_id, profile_id)
);

create table book_people (
  book_id    uuid references books(id) on delete cascade,
  person_id  uuid references people(id) on delete cascade,
  role       book_person_role not null default 'main',
  honorific  text,
  created_at timestamptz not null default now(),
  primary key (book_id, person_id)
);

create table blueprints (
  id              uuid primary key default gen_random_uuid(),
  book_id         uuid not null references books(id) on delete cascade,
  version         int  not null,
  is_current      bool not null default true,
  intake          jsonb not null default '{}'::jsonb,
  interview_rules text not null default '',
  writing_style   text not null default '',
  avoid_topics    text,
  created_by      text not null default 'family',
  created_at      timestamptz not null default now(),
  unique (book_id, version)
);

create table chapters (
  id          uuid primary key default gen_random_uuid(),
  book_id     uuid not null references books(id) on delete cascade,
  sort_order  int  not null default 0,
  title       text not null,
  summary     text,
  status      chapter_status not null default 'collecting',
  min_stories int  not null default 5,
  locked_at   timestamptz,
  created_at  timestamptz not null default now()
);

-- ---------- 이야기 재료 ----------
create table photos (
  id              uuid primary key default gen_random_uuid(),
  drive_file_id   text unique,
  storage_path    text,                       -- 베타: 드라이브 대신 원본 위치 (설계도에 없는 칼럼)
  original_name   text not null default '',
  thumbnail_path  text,
  width           int,
  height          int,
  period_text     text,
  place_text      text,
  others_text     text,
  link_status     photo_link_status not null default 'ok',
  last_checked_at timestamptz,
  uploaded_by     uuid not null default auth.uid() references profiles(id),
  created_at      timestamptz not null default now()
);

create table photo_people (
  photo_id      uuid references photos(id) on delete cascade,
  person_id     uuid references people(id) on delete cascade,
  position_note text,
  created_at    timestamptz not null default now(),
  primary key (photo_id, person_id)
);

create table questions (
  id             uuid primary key default gen_random_uuid(),
  book_id        uuid not null references books(id) on delete cascade,
  chapter_id     uuid references chapters(id) on delete set null,
  person_id      uuid references people(id) on delete set null,
  text           text not null,
  source         question_source not null default 'family',
  from_story_id  uuid,                         -- FK 는 stories 생성 뒤 추가
  photo_id       uuid references photos(id) on delete set null,
  status         question_status not null default 'pending',
  sort_order     int not null default 0,
  created_at     timestamptz not null default now()
);

create table stories (
  id             uuid primary key default gen_random_uuid(),
  person_id      uuid not null references people(id) on delete restrict,
  question_id    uuid references questions(id) on delete set null,
  photo_id       uuid references photos(id) on delete set null,
  transcript     text not null,
  audio_file_id  text,
  audio_seconds  int,
  period_text    text,
  place_text     text,
  told_at        timestamptz not null default now(),
  recorded_by    uuid not null default auth.uid() references profiles(id),
  created_at     timestamptz not null default now()
);
alter table questions add constraint questions_from_story_fk
  foreign key (from_story_id) references stories(id) on delete set null;

-- ---------- 책에 엮기·확인·출판 ----------
create table book_items (
  id           uuid primary key default gen_random_uuid(),
  book_id      uuid not null references books(id) on delete cascade,
  chapter_id   uuid not null references chapters(id) on delete cascade,
  sort_order   int  not null default 0,
  item_type    item_type not null,
  story_id     uuid references stories(id) on delete restrict,
  photo_id     uuid references photos(id) on delete restrict,
  edited_text  text not null default '',
  layout_hint  layout_hint not null default 'inline',
  qr_audio     bool not null default false,
  created_at   timestamptz not null default now()
);

create table revisions (
  id            uuid primary key default gen_random_uuid(),
  book_item_id  uuid not null references book_items(id) on delete cascade,
  before_text   text not null default '',
  after_text    text not null default '',
  source        revision_source not null,
  reason        text,
  changed_by    uuid references profiles(id),
  created_at    timestamptz not null default now()
);

create table approvals (
  id            uuid primary key default gen_random_uuid(),
  chapter_id    uuid not null references chapters(id) on delete cascade,
  book_item_id  uuid references book_items(id) on delete cascade,
  person_id     uuid not null references people(id),
  decision      approval_decision not null,
  note          text,
  audio_file_id text,
  recorded_by   uuid not null default auth.uid() references profiles(id),
  created_at    timestamptz not null default now()
);

create table editions (
  id               uuid primary key default gen_random_uuid(),
  book_id          uuid not null references books(id) on delete cascade,
  edition_no       int  not null,
  interior_pdf_id  text not null,
  cover_pdf_id     text not null,
  page_count       int  not null,
  published_by     uuid not null default auth.uid() references profiles(id),
  published_at     timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  unique (book_id, edition_no)
);

create index on chapters (book_id, sort_order);
create index on questions (book_id, status, sort_order);
create index on stories (person_id, told_at);
create index on stories (photo_id);
create index on photo_people (person_id);
create index on book_items (chapter_id, sort_order);

-- =====================================================================
-- 자동 처리 (트리거)
-- =====================================================================
-- 가입하면 profiles 자동 생성
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, display_name, email)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email,'@',1)), new.email)
  on conflict (id) do nothing;
  -- 가족이 미리 적어 둔 어르신 이메일이면 그 어르신과 연결
  update people set profile_id = new.id
   where profile_id is null and login_email is not null and lower(login_email) = lower(new.email);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- 책을 만들면 만든 사람이 '주인' 멤버가 됨
create or replace function handle_new_book() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into book_members (book_id, profile_id, role) values (new.id, new.owner_id, 'owner')
  on conflict do nothing;
  return new;
end $$;
create trigger on_book_created after insert on books
  for each row execute function handle_new_book();

-- 구술 원본은 저장 후 고치지 않음 (원칙 3)
-- (질문·사진이 지워질 때 연결만 끊기는 것은 허용)
create or replace function forbid_story_change() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and new.person_id = old.person_id and new.transcript = old.transcript
     and new.audio_file_id is not distinct from old.audio_file_id
     and new.told_at = old.told_at and new.recorded_by = old.recorded_by
     and (new.question_id is null or new.question_id = old.question_id)
     and (new.photo_id is null or new.photo_id = old.photo_id) then
    return new;
  end if;
  raise exception '구술 원본(stories)은 수정·삭제할 수 없습니다. 다듬은 원고는 book_items/revisions 에 남기세요.';
end $$;
create trigger stories_immutable before update or delete on stories
  for each row execute function forbid_story_change();

-- 설계도 새 버전을 넣으면 이전 버전 is_current 해제
create or replace function blueprint_set_current() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_current then
    update blueprints set is_current = false where book_id = new.book_id and id <> new.id;
  end if;
  return new;
end $$;
create trigger on_blueprint_insert after insert on blueprints
  for each row execute function blueprint_set_current();

-- =====================================================================
-- 권한 도우미 함수 (RLS 에서 사용, 재귀 방지용 security definer)
-- =====================================================================
create or replace function is_book_member(b uuid, roles member_role[] default array['owner','editor','viewer']::member_role[])
returns bool language sql stable security definer set search_path = public as $$
  select exists (select 1 from book_members m
                 where m.book_id = b and m.profile_id = auth.uid() and m.role = any(roles));
$$;

-- 어르신을 볼 수 있는가: 그 어르신이 나오는 책의 멤버이거나, 직접 등록한 사람이거나, 본인
create or replace function can_see_person(p uuid) returns bool
language sql stable security definer set search_path = public as $$
  select exists (select 1 from people x where x.id = p and (x.created_by = auth.uid() or x.profile_id = auth.uid()))
      or exists (select 1 from book_people bp join book_members m on m.book_id = bp.book_id
                 where bp.person_id = p and m.profile_id = auth.uid());
$$;

-- 어르신 자료를 추가/수정할 수 있는가: 등록자이거나 그 어르신 책의 주인·편집
create or replace function can_edit_person(p uuid) returns bool
language sql stable security definer set search_path = public as $$
  select exists (select 1 from people x where x.id = p and (x.created_by = auth.uid() or x.profile_id = auth.uid()))
      or exists (select 1 from book_people bp join book_members m on m.book_id = bp.book_id
                 where bp.person_id = p and m.profile_id = auth.uid() and m.role in ('owner','editor'));
$$;

-- 사진을 볼 수 있는가: 올린 사람이거나, 사진 속 어르신을 볼 수 있는 사람
create or replace function can_see_photo(ph uuid) returns bool
language sql stable security definer set search_path = public as $$
  select exists (select 1 from photos x where x.id = ph and x.uploaded_by = auth.uid())
      or exists (select 1 from photo_people pp where pp.photo_id = ph and can_see_person(pp.person_id));
$$;

create or replace function can_edit_photo(ph uuid) returns bool
language sql stable security definer set search_path = public as $$
  select exists (select 1 from photos x where x.id = ph and x.uploaded_by = auth.uid())
      or exists (select 1 from photo_people pp where pp.photo_id = ph and can_edit_person(pp.person_id));
$$;

-- 로그인한 사람이 이 책에 나오는 어르신 본인인가
create or replace function is_book_elder(b uuid) returns bool
language sql stable security definer set search_path = public as $$
  select exists (select 1 from book_people bp join people p on p.id = bp.person_id
                 where bp.book_id = b and p.profile_id = auth.uid());
$$;

create or replace function shares_book_with(other uuid) returns bool
language sql stable security definer set search_path = public as $$
  select exists (select 1 from book_members a join book_members b on a.book_id = b.book_id
                 where a.profile_id = auth.uid() and b.profile_id = other);
$$;

-- 이메일로 가족을 책 멤버로 초대 (주인만). 상대가 먼저 가입해 있어야 함.
create or replace function add_book_member(b uuid, member_email text, member_role member_role default 'editor', member_relation text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  if not is_book_member(b, array['owner']::member_role[]) then
    raise exception '책 주인만 가족을 초대할 수 있습니다.';
  end if;
  select id into pid from profiles where lower(email) = lower(member_email);
  if pid is null then
    raise exception '그 이메일로 가입한 가족이 없습니다. 먼저 한 번 로그인해 달라고 해 주세요.';
  end if;
  insert into book_members (book_id, profile_id, role, relation)
  values (b, pid, member_role, member_relation)
  on conflict (book_id, profile_id) do update set role = excluded.role, relation = excluded.relation;
  return pid;
end $$;

-- 어르신 로그인 이메일 지정 (그 어르신을 고칠 수 있는 가족만). 이미 가입한 이메일이면 바로 연결.
create or replace function set_elder_login(person uuid, elder_email text)
returns text language plpgsql security definer set search_path = public as $$
declare pid uuid; e text := nullif(lower(trim(elder_email)), '');
begin
  if not can_edit_person(person) then raise exception '이 어르신 정보를 고칠 권한이 없습니다.'; end if;
  if e is not null then select p.id into pid from profiles p where lower(p.email) = e; end if;
  if pid is not null and exists (select 1 from book_members m where m.profile_id = pid) then
    raise exception '이 이메일은 가족 계정으로 쓰이고 있습니다. 어르신용 이메일을 따로 넣어 주세요.';
  end if;
  update people set login_email = e, profile_id = pid where id = person;
  return case when e is null then 'cleared' when pid is null then 'waiting' else 'linked' end;
end $$;

-- 어르신 화면에서 질문 상태만 바꾸기 (어르신은 질문 표를 직접 고칠 수 없음)
create or replace function elder_mark_question(qid uuid, new_status question_status)
returns void language plpgsql security definer set search_path = public as $$
begin
  if new_status not in ('asked','answered','skipped') then raise exception '바꿀 수 없는 상태입니다.'; end if;
  update questions q set status = new_status
   where q.id = qid and is_book_elder(q.book_id) and not (q.status = 'answered' and new_status <> 'answered');
end $$;

-- =====================================================================
-- RLS (설계도 04 권한 규칙)
-- 어르신 본인(people.profile_id)은 자기가 나오는 책·장·질문을 보고, 자기 구술·사진 말씀을 추가할 수 있음
-- =====================================================================
alter table profiles     enable row level security;
alter table people       enable row level security;
alter table books        enable row level security;
alter table book_members enable row level security;
alter table book_people  enable row level security;
alter table blueprints   enable row level security;
alter table chapters     enable row level security;
alter table photos       enable row level security;
alter table photo_people enable row level security;
alter table questions    enable row level security;
alter table stories      enable row level security;
alter table book_items   enable row level security;
alter table revisions    enable row level security;
alter table approvals    enable row level security;
alter table editions     enable row level security;

-- 가족 계정: 같은 책 멤버끼리 이름만 볼 수 있음, 고치는 건 본인만
-- (행 단위 RLS 라 이메일 칼럼을 숨기려면 아래 member_names 뷰를 쓰고 profiles 직접 조회는 본인만)
create policy profiles_self_select on profiles for select using (id = auth.uid());
create policy profiles_self_update on profiles for update using (id = auth.uid()) with check (id = auth.uid());
create policy profiles_shared_select on profiles for select using (shares_book_with(id));
revoke select, update on profiles from anon, authenticated;
grant select (id, display_name, created_at) on profiles to authenticated;   -- 이메일·전화는 API 로 안 보임
grant update (display_name, phone) on profiles to authenticated;
create view member_names with (security_invoker = true) as select id, display_name from profiles;
revoke all on member_names from anon;
grant select on member_names to authenticated;

-- 책 / 장 / 설계도 / 책 항목 / 판: 그 책 멤버가 보고, 주인·편집이 고침
create policy books_select on books for select using (is_book_member(id) or owner_id = auth.uid() or is_book_elder(id));
create policy books_insert on books for insert with check (owner_id = auth.uid());
create policy books_update on books for update using (is_book_member(id, array['owner','editor']::member_role[]));
create policy books_delete on books for delete using (owner_id = auth.uid());

create policy members_select on book_members for select using (is_book_member(book_id));
create policy members_owner_all on book_members for all
  using (is_book_member(book_id, array['owner']::member_role[]))
  with check (is_book_member(book_id, array['owner']::member_role[]));
create policy members_leave on book_members for delete using (profile_id = auth.uid() and role <> 'owner');

create policy book_people_select on book_people for select using (is_book_member(book_id) or is_book_elder(book_id));
create policy book_people_write on book_people for all
  using (is_book_member(book_id, array['owner','editor']::member_role[]))
  with check (is_book_member(book_id, array['owner','editor']::member_role[]) and can_see_person(person_id));

do $$
declare t text;
begin
  foreach t in array array['blueprints','chapters','questions','book_items'] loop
    execute format('create policy %1$s_select on %1$s for select using (is_book_member(book_id)%2$s)', t,
                   case when t in ('chapters','questions') then ' or is_book_elder(book_id)' else '' end);
    execute format('create policy %1$s_write on %1$s for all using (is_book_member(book_id, array[''owner'',''editor'']::member_role[])) with check (is_book_member(book_id, array[''owner'',''editor'']::member_role[]))', t);
  end loop;
end $$;

create policy revisions_select on revisions for select
  using (exists (select 1 from book_items i where i.id = book_item_id and is_book_member(i.book_id)));
create policy revisions_insert on revisions for insert
  with check (exists (select 1 from book_items i where i.id = book_item_id and is_book_member(i.book_id, array['owner','editor']::member_role[])));

create policy approvals_select on approvals for select
  using (exists (select 1 from chapters c where c.id = chapter_id and is_book_member(c.book_id)));
create policy approvals_insert on approvals for insert
  with check (recorded_by = auth.uid() and exists (select 1 from chapters c where c.id = chapter_id and is_book_member(c.book_id, array['owner','editor']::member_role[])));

-- 출판 확정: 멤버가 보고, 주인만 만듦
create policy editions_select on editions for select using (is_book_member(book_id));
create policy editions_insert on editions for insert
  with check (published_by = auth.uid() and is_book_member(book_id, array['owner']::member_role[]));

-- (작성자 조건을 정책에 직접 둔 것은 insert ... returning 때 방금 넣은 행이 함수 안에서 안 보이기 때문)
-- 어르신 / 구술 / 사진: 그 어르신이 나오는 책의 멤버가 봄, 주인·편집이 고침 (구술 원본은 추가만)
create policy people_select on people for select using (created_by = auth.uid() or profile_id = auth.uid() or can_see_person(id));
create policy people_insert on people for insert with check (created_by = auth.uid());
create policy people_update on people for update using (can_edit_person(id));
create policy people_delete on people for delete using (created_by = auth.uid());

create policy stories_select on stories for select using (can_see_person(person_id));
create policy stories_insert on stories for insert
  with check (recorded_by = auth.uid() and can_edit_person(person_id)
              and (photo_id is null or can_see_photo(photo_id)));
-- update/delete 정책 없음 = 불가 (트리거로도 막음)

create policy photos_select on photos for select using (uploaded_by = auth.uid() or can_see_photo(id));
create policy photos_insert on photos for insert with check (uploaded_by = auth.uid());
create policy photos_update on photos for update using (can_edit_photo(id));
create policy photos_delete on photos for delete using (uploaded_by = auth.uid());

create policy photo_people_select on photo_people for select using (can_see_photo(photo_id));
create policy photo_people_write on photo_people for all
  using (can_edit_photo(photo_id))
  with check (can_edit_photo(photo_id) and can_see_person(person_id));

-- =====================================================================
-- Storage (사진 원본·미리보기, 녹음). 모두 비공개 버킷.
-- 파일 경로는 "<올린 사람 uid>/..." 로 시작해야 올릴 수 있고,
-- 보기는 그 파일을 가리키는 행(photos/stories/approvals)을 볼 수 있는 사람만.
-- =====================================================================
insert into storage.buckets (id, name, public) values
  ('photos', 'photos', false),
  ('audio',  'audio',  false)
on conflict (id) do nothing;

create policy storage_upload_own_folder on storage.objects for insert to authenticated
  with check (bucket_id in ('photos','audio') and (storage.foldername(name))[1] = auth.uid()::text);

create policy storage_read_photos on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (
           (storage.foldername(name))[1] = auth.uid()::text
        or exists (select 1 from photos p where (p.storage_path = name or p.thumbnail_path = name) and can_see_photo(p.id))));

create policy storage_read_audio on storage.objects for select to authenticated
  using (bucket_id = 'audio' and (
           (storage.foldername(name))[1] = auth.uid()::text
        or exists (select 1 from stories s where s.audio_file_id = name and can_see_person(s.person_id))
        or exists (select 1 from approvals a where a.audio_file_id = name and can_see_person(a.person_id))));

-- =====================================================================
-- 함수 실행 권한: 로그인 안 한 사람(anon)은 불가, 트리거 함수는 API 로 호출 불가
-- =====================================================================
revoke execute on function add_book_member(uuid, text, member_role, text), can_edit_person(uuid), can_edit_photo(uuid),
  can_see_person(uuid), can_see_photo(uuid), elder_mark_question(uuid, question_status), is_book_elder(uuid),
  is_book_member(uuid, member_role[]), set_elder_login(uuid, text), shares_book_with(uuid),
  handle_new_user(), handle_new_book(), blueprint_set_current(), forbid_story_change()
  from public, anon;
revoke execute on function handle_new_user(), handle_new_book(), blueprint_set_current(), forbid_story_change() from authenticated;
grant execute on function add_book_member(uuid, text, member_role, text), can_edit_person(uuid), can_edit_photo(uuid),
  can_see_person(uuid), can_see_photo(uuid), elder_mark_question(uuid, question_status), is_book_elder(uuid),
  is_book_member(uuid, member_role[]), set_elder_login(uuid, text), shares_book_with(uuid) to authenticated;

-- =====================================================================
-- 표 접근 권한 (요즘 Supabase 새 프로젝트는 public 표를 자동 공개하지 않으므로 직접 부여)
-- 실제로 누가 어떤 행을 보는지는 위의 RLS 가 정함
-- =====================================================================
grant usage on schema public to authenticated;
grant select, insert, update, delete on people, books, book_members, book_people, blueprints,
  chapters, photos, photo_people, questions, book_items to authenticated;
grant select, insert on stories, revisions, approvals, editions to authenticated;

-- 말씀별 장 지정 (2026-12-10, 설계도에 없는 표)
-- 같은 말씀을 책마다 다른 장에 둘 수 있게 책+말씀 단위로 저장. chapter_id 가 비어 있으면 "장 미정".
-- 행이 없으면 그 말씀의 질문이 속한 장을 따름. 나중에 원고 단계에서 book_items 를 만들 때 기준이 됨.
create table if not exists story_chapters (
  book_id    uuid not null references books(id) on delete cascade,
  story_id   uuid not null references stories(id) on delete cascade,
  chapter_id uuid references chapters(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (book_id, story_id)
);
alter table story_chapters enable row level security;
create policy story_chapters_select on story_chapters for select using (is_book_member(book_id));
create policy story_chapters_write on story_chapters for all
  using (is_book_member(book_id, array['owner','editor']::member_role[]))
  with check (is_book_member(book_id, array['owner','editor']::member_role[])
              and exists (select 1 from stories s where s.id = story_id and can_see_person(s.person_id))
              and (chapter_id is null or exists (select 1 from chapters c where c.id = chapter_id and c.book_id = story_chapters.book_id)));
grant select, insert, update, delete on story_chapters to authenticated;

-- 말씀 고치기·지우기 (2026-12-10, 설계도에 없는 표)
-- 원칙 3(구술 원본은 고치지 않음)을 지키려고, 고친 글과 지움 표시는 책별로 따로 저장. stories 는 그대로.
-- 나중에 원고 단계에서 book_items.edited_text / revisions 로 옮겨 쓸 수 있음.
create table if not exists story_edits (
  book_id     uuid not null references books(id) on delete cascade,
  story_id    uuid not null references stories(id) on delete cascade,
  edited_text text,                          -- 비어 있으면 원래 말씀 그대로
  hidden      boolean not null default false, -- 지운 말씀 (되살릴 수 있음)
  edited_by   uuid references profiles(id),
  updated_at  timestamptz not null default now(),
  primary key (book_id, story_id)
);
create table if not exists story_revisions (
  id          uuid primary key default gen_random_uuid(),
  book_id     uuid not null references books(id) on delete cascade,
  story_id    uuid not null references stories(id) on delete cascade,
  before_text text,
  after_text  text,                           -- 비어 있으면 원래 말씀으로 되돌림
  reason      text,
  changed_by  uuid references profiles(id),
  created_at  timestamptz not null default now()
);
alter table story_edits enable row level security;
alter table story_revisions enable row level security;
create policy story_edits_select on story_edits for select using (is_book_member(book_id));
create policy story_edits_write on story_edits for all
  using (is_book_member(book_id, array['owner','editor']::member_role[]))
  with check (is_book_member(book_id, array['owner','editor']::member_role[])
              and exists (select 1 from stories s where s.id = story_id and can_see_person(s.person_id)));
create policy story_revisions_select on story_revisions for select using (is_book_member(book_id));
create policy story_revisions_insert on story_revisions for insert
  with check (changed_by = auth.uid() and is_book_member(book_id, array['owner','editor']::member_role[]));
grant select, insert, update, delete on story_edits to authenticated;
grant select, insert on story_revisions to authenticated;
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
