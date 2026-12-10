\set ON_ERROR_STOP 1
-- 가족 A(주인), B(편집 초대), C(남)
insert into auth.users(id,email) values
 ('aaaaaaaa-0000-0000-0000-000000000001','a@x.kr'),
 ('bbbbbbbb-0000-0000-0000-000000000002','b@x.kr'),
 ('cccccccc-0000-0000-0000-000000000003','c@x.kr');
select count(*) as profiles_auto from profiles;

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into books(id,title) values ('10000000-0000-0000-0000-000000000001','아버님 자서전');
select role from book_members;
insert into people(id,name,default_honorific) values ('20000000-0000-0000-0000-000000000001','김철수','아버님') returning name;
insert into book_people(book_id,person_id) values ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001');
insert into chapters(id,book_id,title,sort_order) values ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','고향과 어린 시절',1);
insert into questions(id,book_id,chapter_id,text,source) values ('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','고향 이야기','blueprint') returning text;
insert into photos(id,storage_path,original_name) values ('50000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001/p1.jpg','p1.jpg') returning original_name;
insert into photo_people(photo_id,person_id) values ('50000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001');
insert into stories(person_id,question_id,transcript) values ('20000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','어릴 적 이야기') returning transcript;
insert into stories(person_id,photo_id,transcript) values ('20000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001','이 사진은 1975년 부산');
insert into storage.objects(bucket_id,name) values ('photos','aaaaaaaa-0000-0000-0000-000000000001/p1.jpg');
select add_book_member('10000000-0000-0000-0000-000000000001','b@x.kr','editor','사위') is not null as invited;

-- 원본 수정 불가
update stories set transcript='x';
select count(*)=0 as story_unchanged_ok from stories where transcript='x';

-- B: 편집 멤버 → 보이고 추가 가능
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select (select count(*) from books) b, (select count(*) from people) p, (select count(*) from stories) s, (select count(*) from photos) ph, (select count(*) from storage.objects) obj, (select count(*) from member_names) names;
insert into stories(person_id,photo_id,transcript) values ('20000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001','B가 받아 적음');
do $$ begin perform add_book_member('10000000-0000-0000-0000-000000000001','c@x.kr'); raise exception 'should fail'; exception when others then if sqlerrm='should fail' then raise; end if; raise notice 'B invite blocked: %', sqlerrm; end $$;

-- C: 남 → 아무것도 안 보임, 추가 불가
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
select (select count(*) from books) b, (select count(*) from people) p, (select count(*) from stories) s, (select count(*) from photos) ph, (select count(*) from storage.objects) obj, (select count(*) from profiles) prof;
do $$ begin insert into stories(person_id,transcript,recorded_by) values ('20000000-0000-0000-0000-000000000001','침입', auth.uid()); raise exception 'should fail'; exception when others then if sqlerrm='should fail' then raise; end if; raise notice 'C story blocked: %', sqlerrm; end $$;

-- 어르신 D: A 가 이메일을 미리 지정 → D 가 처음 로그인하면 자동 연결
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select set_elder_login('20000000-0000-0000-0000-000000000001', 'D@x.kr') as elder_link;
insert into people(id,name) values ('20000000-0000-0000-0000-000000000002','다른분');
reset role;
insert into auth.users(id,email) values ('dddddddd-0000-0000-0000-000000000004','d@x.kr');
select profile_id is not null as elder_auto_linked from people where id='20000000-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = 'dddddddd-0000-0000-0000-000000000004';
select (select count(*) from books) b, (select count(*) from chapters) ch, (select count(*) from questions) q, (select count(*) from people) p, (select count(*) from book_members) mem, (select count(*) from photos) ph;
insert into stories(person_id,question_id,transcript) values ('20000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','어르신이 직접 말씀');
select elder_mark_question('40000000-0000-0000-0000-000000000001','answered');
update questions set text='hack';
select count(*)=0 as elder_cannot_edit_question from questions where text='hack';
do $$ begin insert into stories(person_id,transcript,recorded_by) values ('20000000-0000-0000-0000-000000000002','남 대신', auth.uid()); raise exception 'should fail'; exception when others then if sqlerrm='should fail' then raise; end if; raise notice 'elder other-person story blocked'; end $$;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$ begin perform set_elder_login('20000000-0000-0000-0000-000000000001','a@x.kr'); raise exception 'should fail'; exception when others then if sqlerrm='should fail' then raise; end if; raise notice 'family email as elder blocked: %', sqlerrm; end $$;

-- 말씀별 장 지정: 주인은 가능, 남은 불가
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into story_chapters(book_id, story_id, chapter_id) select '10000000-0000-0000-0000-000000000001', id, null from stories limit 1;
select count(*)=1 as owner_story_chapter_ok from story_chapters;
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$ begin insert into story_chapters(book_id, story_id) select '10000000-0000-0000-0000-000000000001', id from stories limit 1; exception when others then raise notice 'C story_chapters blocked'; end $$;
select count(*)=0 as c_sees_none from story_chapters;
select 'ALL RLS TESTS PASSED' as result;
