\set ON_ERROR_STOP 1
-- 편집 가족 B 는 분석 기록을 만들고 고칠 수 있고, 남 C 는 볼 수도 없어야 함
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
insert into ai_runs(id,book_id) values ('70000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001');
update ai_runs set status='done', result='{"summary":"x"}' where id='70000000-0000-0000-0000-000000000001';
insert into questions(book_id,text,source) values ('10000000-0000-0000-0000-000000000001','AI 질문','ai') returning source;
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
select count(*) as c_sees_runs from ai_runs;
\set ON_ERROR_STOP 0
insert into ai_runs(book_id) values ('10000000-0000-0000-0000-000000000001');
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select count(*) as a_sees_runs, max(status) from ai_runs;
