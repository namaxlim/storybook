-- 이미 있는 책의 기본 질문을 새 4장 8문항으로 교체 (2026-12-10)
-- 말씀(stories)이 달린 질문과 그 답은 그대로 둡니다. 가족·AI 가 넣은 질문도 건드리지 않습니다.
begin;

-- 1) 답이 하나도 없는 예전 기본 질문만 지우기
delete from public.questions q
 where q.source = 'blueprint'
   and q.status <> 'answered'
   and not exists (select 1 from public.stories s where s.question_id = q.id);

-- 2) 각 책의 같은 이름 장에 새 기본 질문 8개 넣기 (이미 같은 문장이 있으면 건너뜀)
with t(ch, ord, txt) as (values
  ('고향과 어린 시절', 11, '어린 시절 자라나신 고향 마을의 풍경은 어떠했나요? 지금도 눈을 감으면 가장 먼저 떠오르는 장소나 골목길이 있다면 들려주세요.'),
  ('고향과 어린 시절', 12, '어릴 적 함께 지내던 부모님이나 형제자매, 집안 어른들과의 기억 중 마음속에 가장 따뜻하게 남아 있는 장면이 있으신가요?'),
  ('학창 시절과 청춘의 꿈', 11, '학창 시절의 기억 중 가장 인상 깊었던 일이나, 지금도 가끔 생각나는 선생님·친구 이야기가 있다면 들려주세요.'),
  ('학창 시절과 청춘의 꿈', 12, '젊은 시절 품으셨던 꿈이나, 사회에 첫발을 내디디며 겪으셨던 기억에 남는 경험이 있으신가요?'),
  ('가정을 이루고 살아온 세월', 11, '배우자분과 처음 인연을 맺으셨을 때의 기억이나, 결혼식을 올리고 새 가정을 꾸리시던 때의 이야기를 들려주세요.'),
  ('가정을 이루고 살아온 세월', 12, '자녀들을 키우시면서 가장 보람찼던 순간이나, 바쁜 세월 속에서도 가족과 함께 웃었던 소중한 기억이 있다면 말씀해 주세요.'),
  ('인생의 지혜와 남기고 싶은 말씀', 11, '지나온 세월을 돌아보실 때, 스스로에게 가장 칭찬해 주고 싶은 일이나 뿌듯하게 여기시는 순간은 언제인가요?'),
  ('인생의 지혜와 남기고 싶은 말씀', 12, '사랑하는 자녀와 손주들, 그리고 후손들에게 꼭 전해주고 싶은 삶의 지혜나 당부의 말씀이 있다면 한 말씀 남겨주세요.'))
insert into public.questions (book_id, chapter_id, text, source, sort_order)
select c.book_id, c.id, t.txt, 'blueprint', t.ord
  from t join public.chapters c on c.title = t.ch
 where not exists (select 1 from public.questions q where q.book_id = c.book_id and q.text = t.txt);

commit;

-- 확인: 책마다 질문 수
select b.title, count(q.*) as questions from public.books b left join public.questions q on q.book_id = b.id group by b.title;
