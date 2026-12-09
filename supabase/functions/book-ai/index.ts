// =====================================================================
// book-ai : 책 한 권의 말씀(구술)과 사진을 AI(기본 Gemini)가 통째로 읽고
//           요약·인물·연표·사진 설명·빈칸 + 어르신 맞춤 질문을 만듭니다.
// 호출: 앱에서 db.functions.invoke("book-ai", { body: { book_id, person_id, count } })
// 비밀: GEMINI_API_KEY (Supabase → Edge Functions → Secrets 에 등록, 화면 코드에는 없음)
//       GEMINI_API_KEY 가 없고 ANTHROPIC_API_KEY 가 있으면 Claude 로 분석합니다.
//       모델을 바꾸려면 비밀 GEMINI_MODEL 에 모델 이름을 넣으세요 (기본 gemini-3.8-flash, 무료 사용량 있음).
// 배포 설정: verify_jwt = false (새 키 방식). 대신 아래에서 로그인 사용자를 직접 확인합니다.
// =====================================================================
import Anthropic from "npm:@anthropic-ai/sdk";
import { GoogleGenAI } from "npm:@google/genai";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";
import { INTERVIEWER_SKILL, SKILL_VERSION } from "./skill.ts";

const CLAUDE_MODEL = "claude-opus-5-5";
const GEMINI_MODEL = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
const useGemini = () => !!Deno.env.get("GEMINI_API_KEY");
const modelName = () => (useGemini() ? GEMINI_MODEL : CLAUDE_MODEL);
const MAX_PHOTOS = 60;          // 가정: 한 번 분석에 사진은 최근 60장까지 (썸네일 480px 사용)
const DEFAULT_QUESTIONS = 10;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const publishableKey = () => {
  const keys = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  return keys ? JSON.parse(keys)["default"] : Deno.env.get("SUPABASE_ANON_KEY")!;
};

// ---------------------------------------------------------------- 결과 형식
const str = { type: "string" };
const strArr = { type: "array", items: { type: "string" } };
const intArr = { type: "array", items: { type: "integer" } };
const obj = (props: Record<string, unknown>) => ({
  type: "object", properties: props, required: Object.keys(props), additionalProperties: false,
});
const RESULT_SCHEMA = obj({
  summary: str,
  people: { type: "array", items: obj({ name: str, relation: str, note: str, story_nos: intArr }) },
  timeline: { type: "array", items: obj({ when: str, event: str, is_guess: { type: "boolean" }, story_nos: intArr }) },
  places: { type: "array", items: obj({ name: str, note: str }) },
  photos: { type: "array", items: obj({ photo_no: { type: "integer" }, description: str, links: str }) },
  themes: strArr,
  gaps: { type: "array", items: obj({ chapter: str, missing: str }) },
  questions: {
    type: "array",
    items: obj({
      text: str,
      chapter: str,
      kind: { type: "string", enum: ["gap", "followup", "photo", "person", "era", "reflection"] },
      reason: str,
      story_nos: intArr,
      photo_no: { type: "integer" }, // 사진 질문이 아니면 0
    }),
  },
});

// ---------------------------------------------------------------- 자료 모으기 (로그인한 가족 권한 = RLS 그대로)
async function gather(sb: SupabaseClient, bookId: string, personId: string | null) {
  const must = <T>(r: { data: T | null; error: unknown }) => { if (r.error) throw r.error; return r.data as T; };
  const book = must<any>(await sb.from("books").select("*").eq("id", bookId).single());
  const bp = must<any[]>(await sb.from("book_people").select("*").eq("book_id", bookId));
  const ids = bp.map((x) => x.person_id);
  const people = ids.length ? must<any[]>(await sb.from("people").select("*").in("id", ids)) : [];
  const chapters = must<any[]>(await sb.from("chapters").select("*").eq("book_id", bookId).order("sort_order"));
  const questions = must<any[]>(await sb.from("questions").select("*").eq("book_id", bookId));
  const blueprint = must<any[]>(await sb.from("blueprints").select("*").eq("book_id", bookId).eq("is_current", true).limit(1))[0];
  const stories = ids.length ? must<any[]>(await sb.from("stories").select("*").in("person_id", ids).order("told_at")) : [];
  const links = ids.length ? must<any[]>(await sb.from("photo_people").select("*").in("person_id", ids)) : [];
  const photoIds = [...new Set([...links.map((l) => l.photo_id), ...stories.map((s) => s.photo_id).filter(Boolean)])];
  const photos = photoIds.length
    ? must<any[]>(await sb.from("photos").select("*").in("id", photoIds).order("created_at", { ascending: false })).slice(0, MAX_PHOTOS)
    : [];
  return { book, bp, people, chapters, questions, blueprint, stories, photos, target: people.find((p) => p.id === personId) || people[0] };
}

// 자료 조각: 글 또는 사진(base64 JPEG). AI 마다 보내는 모양만 다르게 바꿈.
type Part = { text: string } | { jpeg: string };
async function buildContent(sb: SupabaseClient, d: Awaited<ReturnType<typeof gather>>, count: number) {
  const content: Part[] = [];
  const nameOf = (id: string) => d.people.find((p) => p.id === id)?.name ?? "";
  const chTitle = (id: string | null) => d.chapters.find((c) => c.id === id)?.title ?? "";
  const qMap = Object.fromEntries(d.questions.map((x) => [x.id, x]));
  const photoNo = Object.fromEntries(d.photos.map((p, i) => [p.id, i + 1]));

  const t = d.target;
  const honor = d.bp.find((x) => x.person_id === t?.id)?.honorific || t?.default_honorific || t?.name;
  const bpLines = d.blueprint
    ? [d.blueprint.interview_rules && `질문할 때 지켜 주세요: ${d.blueprint.interview_rules}`,
       d.blueprint.avoid_topics && `피할 이야기(절대 묻지 않기): ${d.blueprint.avoid_topics}`,
       d.blueprint.writing_style && `책 문체: ${d.blueprint.writing_style}`].filter(Boolean)
    : [];
  content.push({
    text: [
      `# 책 정보`,
      `제목: ${d.book.title}${d.book.subtitle ? ` (${d.book.subtitle})` : ""} / 종류: ${d.book.purpose}`,
      d.book.target_reason ? `만드는 까닭: ${d.book.target_reason}` : "",
      `장 구성: ${d.chapters.map((c, i) => `${i + 1}장 ${c.title}(최소 ${c.min_stories}개)`).join(", ")}`,
      `# 질문 받으실 어르신`,
      `${t?.name ?? ""} · 호칭 "${honor ?? ""}"${t?.birth_year ? ` · ${t.birth_year}년생` : ""}${t?.hometown ? ` · 고향 ${t.hometown}` : ""}`,
      d.people.length > 1 ? `이 책의 다른 분: ${d.people.filter((p) => p.id !== t?.id).map((p) => p.name).join(", ")}` : "",
      ...(bpLines.length ? ["# 이 책만의 규칙 (가족이 정함, 반드시 지키기)", ...bpLines] : []),
      `# 이미 있는 질문 (다시 만들지 말 것)`,
      ...d.questions.map((x) => `- [${x.status}] ${x.text}`),
    ].filter(Boolean).join("\n"),
  });

  content.push({
    text: `# 모인 말씀 (${d.stories.length}개)\n` + (d.stories.map((s, i) => {
      const qq = qMap[s.question_id];
      const head = [`[말씀 ${i + 1}]`, nameOf(s.person_id), chTitle(qq?.chapter_id), s.photo_id ? `사진 ${photoNo[s.photo_id] ?? "?"}번 보며` : "",
        [s.period_text, s.place_text].filter(Boolean).join(" · ")].filter(Boolean).join(" / ");
      return `${head}\n${qq ? `질문: ${qq.text}\n` : ""}말씀: ${s.transcript}`;
    }).join("\n\n") || "(아직 없음)"),
  });

  for (const [i, p] of d.photos.entries()) {
    const path = p.thumbnail_path || p.storage_path;
    const info = [p.period_text && `시기 ${p.period_text}`, p.place_text && `장소 ${p.place_text}`, p.others_text && `함께 ${p.others_text}`].filter(Boolean).join(", ");
    content.push({ text: `[사진 ${i + 1}] ${info || "가족이 적은 정보 없음"}` });
    const { data: blob } = await sb.storage.from("photos").download(path);
    if (blob) {
      content.push({ jpeg: encodeBase64(new Uint8Array(await blob.arrayBuffer())) });
    }
  }
  content.push({ text: `위 자료를 정리하고, ${honor ?? "어르신"}께 드릴 다음 질문을 ${count}개 만들어 주세요.` });
  return content;
}

// ---------------------------------------------------------------- AI 부르기
type AiOut = { result: any; model: string; input_tokens: number | null; output_tokens: number | null };

async function askGemini(content: Part[]): Promise<AiOut> {
  const ai = new GoogleGenAI({ apiKey: Deno.env.get("GEMINI_API_KEY")!, apiVersion: "v1beta" }); // 문서 예시와 같은 v1beta 주소
  const res = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: [{ role: "user", parts: content.map((p) => ("jpeg" in p ? { inlineData: { mimeType: "image/jpeg", data: p.jpeg } } : { text: p.text })) }],
    config: {
      systemInstruction: INTERVIEWER_SKILL,
      responseMimeType: "application/json",
      responseJsonSchema: RESULT_SCHEMA,
      maxOutputTokens: 32000,
    },
  });
  const reason = res.candidates?.[0]?.finishReason;
  if (res.promptFeedback?.blockReason || reason === "SAFETY") throw new Error("AI 가 이 자료의 분석을 거절했습니다.");
  if (reason === "MAX_TOKENS") throw new Error("결과가 너무 길어 잘렸습니다. 질문 개수를 줄여 다시 해 주세요.");
  if (!res.text) throw new Error(`AI 답이 비어 있습니다 (${reason ?? "이유 없음"}).`);
  return {
    result: JSON.parse(res.text), model: res.modelVersion || GEMINI_MODEL,
    input_tokens: res.usageMetadata?.promptTokenCount ?? null, output_tokens: res.usageMetadata?.candidatesTokenCount ?? null,
  };
}

async function askClaude(content: Part[]): Promise<AiOut> {
  const client = new Anthropic(); // ANTHROPIC_API_KEY 비밀을 자동으로 읽음
  const msg = await client.beta.messages.stream({
    model: CLAUDE_MODEL,
    max_tokens: 32000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // 안전 판단으로 거절되면 다른 모델이 이어서 처리
    output_config: { effort: "high", format: { type: "json_schema", schema: RESULT_SCHEMA } },
    system: INTERVIEWER_SKILL,
    messages: [{ role: "user", content: content.map((p) => ("jpeg" in p
      ? { type: "image", source: { type: "base64", media_type: "image/jpeg", data: p.jpeg } }
      : { type: "text", text: p.text })) }],
  } as any).finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("AI 가 이 자료의 분석을 거절했습니다.");
  if (msg.stop_reason === "max_tokens") throw new Error("결과가 너무 길어 잘렸습니다. 질문 개수를 줄여 다시 해 주세요.");
  const text = msg.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return { result: JSON.parse(text), model: msg.model, input_tokens: msg.usage.input_tokens, output_tokens: msg.usage.output_tokens };
}

// ---------------------------------------------------------------- 분석 실행 (백그라운드)
async function run(sb: SupabaseClient, runId: string, bookId: string, personId: string | null, count: number) {
  const done = (patch: Record<string, unknown>) =>
    sb.from("ai_runs").update({ ...patch, finished_at: new Date().toISOString() }).eq("id", runId);
  try {
    const d = await gather(sb, bookId, personId);
    await sb.from("ai_runs").update({ story_count: d.stories.length, photo_count: d.photos.length, person_id: d.target?.id ?? null }).eq("id", runId);
    const content = await buildContent(sb, d, count);

    const out = useGemini() ? await askGemini(content) : await askClaude(content);
    const r = out.result;

    // 번호 → 실제 id 로 바꿔 저장 (앱에서 말씀·사진으로 바로 이동할 수 있게)
    const sid = (n: number) => d.stories[n - 1]?.id;
    const pid = (n: number) => d.photos[n - 1]?.id;
    r.people?.forEach((x: any) => (x.story_ids = x.story_nos.map(sid).filter(Boolean)));
    r.timeline?.forEach((x: any) => (x.story_ids = x.story_nos.map(sid).filter(Boolean)));
    r.photos?.forEach((x: any) => (x.photo_id = pid(x.photo_no) ?? null));
    r.questions?.forEach((x: any) => {
      x.story_ids = x.story_nos.map(sid).filter(Boolean);
      x.photo_id = x.photo_no ? pid(x.photo_no) ?? null : null;
      x.chapter_id = d.chapters.find((c) => c.title === x.chapter)?.id ?? null;
    });

    await done({ status: "done", model: out.model, result: r, input_tokens: out.input_tokens, output_tokens: out.output_tokens });
  } catch (e) {
    console.error(e);
    await done({ status: "error", error: String((e as Error)?.message ?? e).slice(0, 500) });
  }
}

// ---------------------------------------------------------------- 요청 받기
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!Deno.env.get("GEMINI_API_KEY") && !Deno.env.get("ANTHROPIC_API_KEY")) return json({ error: "AI 키(GEMINI_API_KEY)가 아직 등록되지 않았습니다." }, 500);

  const auth = req.headers.get("Authorization") ?? "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, publishableKey(), { global: { headers: { Authorization: auth } } });
  const { data: u } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
  if (!u?.user) return json({ error: "로그인이 필요합니다." }, 401);

  const { book_id, person_id = null, count = DEFAULT_QUESTIONS } = await req.json().catch(() => ({}));
  if (!book_id) return json({ error: "book_id 가 필요합니다." }, 400);
  const { data: canEdit } = await sb.rpc("is_book_member", { b: book_id, roles: ["owner", "editor"] });
  if (!canEdit) return json({ error: "이 책을 편집할 수 있는 가족만 AI 분석을 할 수 있습니다." }, 403);

  // 같은 책 분석이 이미 돌고 있으면 그걸 기다리게 함 (중복 과금 방지)
  const { data: busy } = await sb.from("ai_runs").select("id").eq("book_id", book_id).eq("status", "running")
    .gt("created_at", new Date(Date.now() - 10 * 60_000).toISOString()).limit(1);
  if (busy?.length) return json({ run_id: busy[0].id, already_running: true });

  const { data: row, error } = await sb.from("ai_runs")
    .insert({ book_id, person_id, model: modelName(), skill_version: SKILL_VERSION, created_by: u.user.id }).select("id").single();
  if (error) return json({ error: error.message }, 500);

  const n = Math.min(Math.max(parseInt(String(count)) || DEFAULT_QUESTIONS, 3), 20);
  // @ts-ignore EdgeRuntime 은 Supabase 실행 환경에 있음
  EdgeRuntime.waitUntil(run(sb, row.id, book_id, person_id, n));
  return json({ run_id: row.id });
});
