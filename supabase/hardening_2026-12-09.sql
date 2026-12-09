-- 보안 강화 (autobiography 프로젝트에 한 번 실행). 지워지는 데이터 없음.
revoke execute on function public.add_book_member(uuid, text, public.member_role, text), public.can_edit_person(uuid), public.can_edit_photo(uuid),
  public.can_see_person(uuid), public.can_see_photo(uuid), public.elder_mark_question(uuid, public.question_status), public.is_book_elder(uuid),
  public.is_book_member(uuid, public.member_role[]), public.set_elder_login(uuid, text), public.shares_book_with(uuid),
  public.handle_new_user(), public.handle_new_book(), public.blueprint_set_current(), public.forbid_story_change()
  from public, anon;
revoke execute on function public.handle_new_user(), public.handle_new_book(), public.blueprint_set_current(), public.forbid_story_change() from authenticated;
grant execute on function public.add_book_member(uuid, text, public.member_role, text), public.can_edit_person(uuid), public.can_edit_photo(uuid),
  public.can_see_person(uuid), public.can_see_photo(uuid), public.elder_mark_question(uuid, public.question_status), public.is_book_elder(uuid),
  public.is_book_member(uuid, public.member_role[]), public.set_elder_login(uuid, text), public.shares_book_with(uuid) to authenticated;
create policy profiles_shared_select on public.profiles for select using (public.shares_book_with(id));
revoke select, update on public.profiles from anon, authenticated;
grant select (id, display_name, created_at) on public.profiles to authenticated;
grant update (display_name, phone) on public.profiles to authenticated;
alter view public.member_names set (security_invoker = true);
revoke all on public.member_names from anon;
grant select on public.member_names to authenticated;

-- 표 접근 권한 (2026-12-09 추가 적용)
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.people, public.books, public.book_members, public.book_people, public.blueprints,
  public.chapters, public.photos, public.photo_people, public.questions, public.book_items to authenticated;
grant select, insert on public.stories, public.revisions, public.approvals, public.editions to authenticated;
