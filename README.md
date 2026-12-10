# 이야기책 구술 웹 v1 (가족 베타)

어르신 구술 인터뷰 + 사진 올리기·사진에 말씀(코멘트) 남기기. `데이타베이스_설계도(2026-12-09)` 기준.

## 바로 써 보기 (체험 모드)
`js/config.js` 가 비어 있으면 체험 모드입니다. 모든 기록이 **그 브라우저에만** 저장됩니다.
- 이 폴더를 아무 정적 웹서버로 열기: `python3 -m http.server 8000` → http://localhost:8000
- 말로 적기(음성 인식)는 크롬·엣지에서 됩니다. 마이크 권한은 https 또는 localhost 에서만 뜹니다.

## 가족이 함께 쓰기 (Supabase 연결)
1. supabase.com 에서 프로젝트 만들기 (리전: Northeast Asia (Seoul))
2. SQL Editor 에 `supabase/schema.sql` 전체를 붙여넣고 실행 (표 15개, 권한 규칙, 사진·녹음 저장소)
3. Authentication → URL Configuration 에 웹 주소(예: GitHub Pages 주소) 추가
4. Project Settings → API 의 Project URL 과 anon key 를 `js/config.js` 에 넣기
5. 이 폴더를 GitHub Pages 등에 올리기 (빌드 과정 없음)

## 가족 계정과 어르신 계정
- 둘 다 이메일 링크 로그인. 가족은 책을 만들거나 초대받아 `book_members`(주인·편집·보기)로 들어옴.
- 어르신: 가족이 ⚙️ 설정 → 이 책의 어르신 → "로그인 이메일"을 저장 → 어르신이 그 이메일로 처음 로그인하면 `people.profile_id` 가 자동 연결.
  어르신 화면은 큰 글씨에 🎙️ 구술·📷 사진 탭만 있고, 본인 말씀만 저장할 수 있음(질문 추가·설정·모음 없음).
- 가족은 "👀 어르신 화면 미리보기"로 어르신이 보는 화면을 확인할 수 있음.
- 가정: 어르신은 이메일 사용이 어려우실 수 있어, 가족이 어르신 휴대폰에서 한 번 대신 로그인해 드리는 흐름을 기본으로 봄(로그인 상태는 유지됨).

## 화면
| 탭 | 하는 일 | 쓰는 표 |
|---|---|---|
| 🎙️ 구술 | 질문 크게 보기·소리로 읽기, 말로 적기(목소리 녹음은 다음 단계), 건너뛰기, 가족 질문 추가 | questions, stories |
| 📷 사진 | 사진 올리기(미리보기 자동 생성), 사진 속 어르신·위치·시기·장소, **사진에 대한 말씀 남기기**, 사진으로 질문 만들기 | photos, photo_people, stories(photo_id), questions(photo_id) |
| 📚 모음 | 장별로 모인 이야기, 장별 목표 대비 개수, 이어 묻기, 전체 복사·txt 저장 | stories, questions |
| ⚙️ 설정 | 책 정보·목표일, 장 구성·순서·최소 이야기 수, 어르신 추가, 가족 초대(주인), 예전 구술 웹 txt 가져오기 | books, chapters, people, book_people, book_members |

## 🤖 AI 책 분석 · 맞춤 질문 (2026-12-09 추가)
📚 모음 → **🤖 AI 책 분석** (주인·편집 가족만). 책 한 권에 모인 말씀 전체와 사진(썸네일)을 AI(기본 Gemini)가 한 번에 읽고
요약·자주 나오는 사람·연표·장소·사진 설명·빈 장을 정리한 뒤, 어르신 맞춤 다음 질문을 이유와 함께 추천합니다.
추천 질문은 가족이 골라 **➕ 질문 목록에 넣기** 를 눌러야 구술 탭에 들어갑니다(출처 "AI 추천").

| 부분 | 파일 |
|---|---|
| 인터뷰어 스킬(질문 만드는 고정 지침) | `supabase/functions/book-ai/skill.ts` |
| 서버 함수 (AI 키는 여기 비밀로만) | `supabase/functions/book-ai/index.ts` |
| 추가 표·권한 | `supabase/ai_2026-12-09.sql` (`ai_runs` 표, 질문 출처 `ai`) |
| 책별 질문 방식 | 화면의 "질문할 때 지켜 주세요 / 피할 이야기" → `blueprints.interview_rules / avoid_topics` (고칠 때마다 새 판) |

켜는 순서
1. SQL Editor 에서 `supabase/ai_2026-12-09.sql` 실행 (지우는 문장 없음)
2. aistudio.google.com 에서 API 키 발급 → Supabase → Edge Functions → Secrets 에 `GEMINI_API_KEY` 로 저장
   (모델 바꾸기: 비밀 `GEMINI_MODEL`. Gemini 키 대신 `ANTHROPIC_API_KEY` 만 있으면 Claude 로 분석)
   주의: Gemini 무료 사용량으로 보낸 자료는 Google 이 서비스 개선에 쓰고 사람이 볼 수도 있음(Google 약관). 결제 등록한 유료 사용은 해당 없음.
3. 함수 `book-ai` 배포, **verify_jwt 끔** (새 publishable 키 방식이라 함수 안에서 로그인 사용자를 직접 확인함)

가정: 모델 `gemini-3.8-flash`(무료 사용량 있음, 2026-12 기준), 사진은 최근 60장까지·480px 썸네일로 보냄, 분석은 백그라운드로 돌고 화면이 4초마다 결과를 확인.
같은 책 분석이 돌고 있으면 새로 시작하지 않음(중복 과금 방지). 체험 모드에서는 "질문 방식" 저장만 되고 분석은 안 됨.

## 설계도와 다르게 한 것 / 가정
- **사진 원본**: 구글 드라이브 연동 전까지 Supabase Storage(`photos` 버킷)에 보관 → `photos.storage_path` 칼럼 추가. `drive_file_id` 는 드라이브 연결 후 채움.
- **사진 코멘트** = 설계도 검토사항 ②안 그대로, 어르신 말씀을 `stories.photo_id` 로 저장. 가족끼리 주고받는 메모용 표는 설계도에 없어 넣지 않음.
- **구술 원본은 고칠 수 없음**: DB 트리거 + RLS 로 막음. 같은 질문에 다시 말씀하시면 새 기록으로 더해짐.
- 목소리 녹음(책 QR용)은 받아쓰기와 마이크 충돌이 있어 v1 에서 뺌. DB 칼럼(audio_file_id)과 audio 버킷은 남겨 둠.
- book_items·revisions·approvals·editions·blueprints 는 표와 권한만 만들어 두고 화면은 2~3단계에서.

## 시험
- `test/supabase_stub.sql` + `test/rls_test.sql` (+ `test/ai_runs_test.sql`): 로컬 PostgreSQL 16 에서 스키마·권한 규칙 시험 (주인/편집/남 세 계정).
- 화면은 체험 모드로 헤드리스 크롬에서 책 만들기→답변→건너뛰기→가족 질문→사진 올리기→사진 말씀→사진 질문→모음→내보내기→예전 txt 가져오기까지 확인.

## 스타일 다시 만들기
화면 글자·색을 바꿔 새 클래스를 쓰면 `css/tailwind.css` 를 다시 만들어야 합니다:
`npx tailwindcss@3 -i in.css -o css/tailwind.css --content "index.html,js/**/*.js" --minify` (in.css 는 `@tailwind base; @tailwind components; @tailwind utilities;` 세 줄)
