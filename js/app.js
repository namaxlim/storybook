// 이야기책 구술 웹 v1 — 데이타베이스_설계도(2026-12-09) 기준
// 화면: 책 고르기 → [구술 | 사진 | 모음 | 설정]
(function () {
  "use strict";

  // ---------------------------------------------------------------- 공통
  const cfg = window.STORYBOOK_CONFIG || {};
  // Claude 미리보기 창 안에서는 외부 서버 연결이 막혀 있어 항상 체험 모드
const inPreview = window.top !== window;
  const useSupabase = !inPreview && !!(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && window.supabase);
  const db = useSupabase ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : window.createLocalDb();

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => ((Math.random() * 16) | 0).toString(16)));
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString("ko-KR") : "");

  const LABEL = {
    purpose: { autobiography: "자서전", couple: "부부 이야기", photo: "사진 이야기", food: "음식 이야기", memorial: "추모집", other: "기타" },
    bookStatus: { collecting: "모으는 중", editing: "다듬는 중", reviewing: "확인 중", confirmed: "확정", published: "출판됨" },
    role: { owner: "주인", editor: "편집", viewer: "보기" },
    personRole: { main: "주인공", co_main: "공동 주인공", appearing: "등장인물" },
    source: { blueprint: "설계도", followup: "이어 묻기", photo: "사진 질문", family: "가족 추가", ai: "AI 추천" },
    aiKind: { gap: "빈칸 채우기", followup: "이어 묻기", photo: "사진 보며", person: "사람 이야기", era: "그 시절", reflection: "돌아보기" },
    qStatus: { pending: "대기", asked: "여쭘", answered: "답변됨", skipped: "건너뜀" },
  };

  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
    clearTimeout(window._toastTimer); window._toastTimer = setTimeout(() => t.classList.add("hidden"), 3200);
  }
  async function q(promise, failMsg) {
    const { data, error } = await promise;
    if (error) { console.error(error); toast((failMsg ? failMsg + ": " : "") + (error.message || "오류")); throw error; }
    return data;
  }
  function ask(msg) {
    return new Promise((res) => {
      const prev = $("modal").classList.contains("hidden") ? null : $("modal-box").innerHTML;
      window._askDone = (v) => { if (prev) $("modal-box").innerHTML = prev; else closeModal(); res(v); };
      openModal(`<div class="p-6 space-y-5"><p class="text-xl font-bold text-[#4A3525]">${esc(msg)}</p>
        <div class="grid grid-cols-2 gap-3"><button class="btn btn-soft text-lg py-3" onclick="_askDone(false)">아니요</button><button class="btn btn-main text-lg py-3" onclick="_askDone(true)">예</button></div></div>`);
    });
  }
  // 저장 버튼 두 번 누름 방지: 같은 작업이 끝나기 전에는 다시 실행하지 않고, 누른 버튼을 잠시 잠금
  const busy = new Set();
  function once(name, fn) {
    return async (...args) => {
      if (busy.has(name)) return;
      busy.add(name);
      const btn = document.activeElement?.tagName === "BUTTON" ? document.activeElement : null;
      const label = btn?.innerHTML;
      if (btn) { btn.disabled = true; btn.style.opacity = ".6"; btn.innerHTML = "처리 중..."; }
      try { return await fn(...args); }
      finally { busy.delete(name); if (btn && btn.isConnected) { btn.disabled = false; btn.style.opacity = ""; btn.innerHTML = label; } }
    };
  }
  function openModal(html) { $("modal-box").innerHTML = html; $("modal").classList.remove("hidden"); }
  function closeModal() { Rec.discard(); $("modal").classList.add("hidden"); $("modal-box").innerHTML = ""; }

  const urlCache = {};
  async function fileUrl(bucket, path) {
    if (!path) return "";
    const k = bucket + "/" + path;
    if (urlCache[k]) return urlCache[k];
    const { data } = await db.storage.from(bucket).createSignedUrl(path, 60 * 60 * 6);
    return (urlCache[k] = data?.signedUrl || "");
  }
  // data-src 가 붙은 <img>/<audio> 를 나중에 채움 (비공개 버킷이라 서명 URL 필요)
  async function hydrateMedia(root = document) {
    for (const el of root.querySelectorAll("[data-bucket][data-path]")) {
      if (el.dataset.done) continue; el.dataset.done = "1";
      el.src = await fileUrl(el.dataset.bucket, el.dataset.path);
    }
  }

  // ---------------------------------------------------------------- 상태
  const S = {
    user: null, book: null, books: [], tab: "interview",
    people: [],      // 이 책의 어르신 [{...person, role, honorific}]
    personId: null,  // 지금 말씀하시는 분
    chapters: [], questions: [], qIndex: 0, largeFont: true,
  };
  const honor = (p) => (p ? p.honorific || p.default_honorific || p.name : "어르신");
  const curPerson = () => S.people.find((p) => p.id === S.personId) || S.people[0] || null;
  const fill = (text) => String(text).replaceAll("{호칭}", honor(curPerson()));

  // ---------------------------------------------------------------- 녹음 (말 → 글 + 목소리 파일)
  // 한 번에 하나의 입력칸만 녹음. 멈췄다 다시 누르면 같은 녹음 파일에 이어서 담김(pause/resume).
  const Rec = {
    recognition: null, active: false, targetId: null, btnId: null, finalText: "",
    media: null, chunks: [], stream: null, seconds: 0, startedAt: 0,
    init() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) return;
      const r = (this.recognition = new SR());
      r.lang = "ko-KR"; r.continuous = true; r.interimResults = true;
      r.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) this.finalText += (this.finalText ? " " : "") + e.results[i][0].transcript.trim();
          else interim += e.results[i][0].transcript;
        }
        const el = $(this.targetId); if (!el) return;
        el.value = this.finalText + (interim ? " " + interim : ""); el.scrollTop = el.scrollHeight;
        this.restarts = 0;
        if (interim === "") Draft.save(this.targetId);
      };
      r.onresult = ((orig) => (e) => { this.heard = true; orig(e); })(r.onresult);
      r.onerror = (e) => {
        console.warn("음성 인식 오류:", e.error);
        // 잠깐 끊긴 것(말 없음·네트워크 흔들림)은 멈추지 않고 onend 에서 다시 이어 들음
        if (["no-speech", "aborted", "network"].includes(e.error)) return;
        const msg = { "not-allowed": "마이크 사용 권한이 막혀 있습니다. 주소창 왼쪽 자물쇠 → 마이크 허용으로 바꿔 주세요.",
          "service-not-allowed": "이 브라우저에서는 말로 적기를 쓸 수 없습니다. 크롬으로 열어 주세요.",
          "audio-capture": "마이크를 쓸 수 없습니다. 노션·줌 등 다른 프로그램이 마이크를 쓰고 있는지, 마이크가 연결되어 있는지 확인해 주세요.",
          network: "말로 적기는 인터넷 연결이 필요합니다. 연결을 확인해 주세요." }[e.error] || "말로 적기 오류: " + e.error;
        this.fails = (this.fails || 0) + 1; toast(msg); this.stop();
      };
      const D = { start: "마이크 연결 중", audiostart: "마이크 켜짐", soundstart: "소리 들림", speechstart: "말소리 인식 중", speechend: "말소리 끝", audioend: "마이크 꺼짐" };
      for (const [ev, label] of Object.entries(D)) r.addEventListener(ev, () => this.diag(label));
      r.addEventListener("result", () => this.diag("글자 받는 중 ✓"));
      r.addEventListener("error", (e) => this.diag("오류: " + e.error));
      r.addEventListener("end", () => this.diag("인식 끝" + (this.active ? " → 다시 시작" : "")));
      r.onend = () => {
        // 끝나는 순간 아직 확정 안 된 글자까지 붙잡아 둠 (끊길 때 마지막 말이 사라지지 않게)
        const el = $(this.targetId); if (el) this.finalText = el.value.trim();
        if (this.targetId) Draft.save(this.targetId, true);
        if (!this.active) return;
        this.restartLater();
      };
    },
    // Claude 아티팩트 미리보기 안에서는 브라우저 마이크가 막혀 있어 플랫폼 받아쓰기(dictation)를 씀
    dict: null,
    useDictation(d) {
      this.dict = d;
      d.onPartial(({ text }) => { this.heard = true; const el = $(this.targetId); if (el && this.active) el.value = this.finalText + (text ? " " + text : ""); });
      d.onFinal(({ text }) => { if (!text) return; this.finalText += (this.finalText ? " " : "") + text.trim(); const el = $(this.targetId); if (el) el.value = this.finalText; Draft.save(this.targetId); });
      d.onState(({ state }) => { if (state === "idle" && this.active) { this.active = false; this.ui(false); } });
    },
    restarts: 0,
    restartLater() {
      clearTimeout(this._restartT);
      if (document.hidden) return; // 화면이 꺼져 있으면 돌아왔을 때 다시 시작
      if (!navigator.onLine) { const t = this.targetId; this.stop(); onMicStopped(t); toast("📴 인터넷이 끊겨 받아쓰기가 멈췄습니다. 적힌 말씀은 기기에 보관합니다. 연결되면 다시 눌러 주세요. (글로 적는 것은 계속 됩니다)"); return; }
      if (++this.restarts > 8) { this.stop(); onMicStopped(this.targetId); toast("받아쓰기가 여러 번 끊겼습니다. 적힌 말씀은 임시저장되어 있으니 [말씀 시작하기]를 다시 눌러 주세요."); return; }
      this._restartT = setTimeout(() => { if (!this.active) return; try { this.recognition.start(); } catch { this.restartLater(); } }, Math.min(300 * this.restarts, 3000));
    },
    wake: null,
    async keepAwake(on) {
      try {
        if (on && !this.wake && navigator.wakeLock) { this.wake = await navigator.wakeLock.request("screen"); this.wake.addEventListener?.("release", () => (this.wake = null)); }
        if (!on && this.wake) { await this.wake.release(); this.wake = null; }
      } catch {}
    },
    supported() { return !!(this.recognition || this.dict); },
    diagLog: [],
    diag(label) {
      this.diagLog.push(label); if (this.diagLog.length > 6) this.diagLog.shift();
      const el = document.querySelector(`[data-rec-diag="${this.targetId}"]`);
      if (el) el.textContent = "상태: " + this.diagLog.join(" → ");
    },
    toggle(targetId, btnId) {
      if (this.active && this.targetId === targetId) { this.stop(); onMicStopped(targetId); return; }
      if (this.active) this.stop();
      if (this.targetId !== targetId) this.discard();
      if (this.dict) {
        window.speechSynthesis?.cancel();
        this.targetId = targetId; this.btnId = btnId;
        this.finalText = ($(targetId)?.value || "").trim();
        this.active = true; this.ui(true); this.keepAwake(true);
        clearInterval(this._saveT); this._saveT = setInterval(() => this.active && Draft.save(this.targetId), 5000);
        this.dict.start().catch((e) => { this.active = false; this.ui(false); toast(String(e?.message || e).includes("not_granted") ? "받아쓰기 권한이 없어 글로 적어 주셔야 합니다." : "받아쓰기를 시작하지 못했습니다."); });
        return;
      }
      if (window.top !== window && window.claude && !this.dict) { toast("받아쓰기를 준비하는 중입니다. 몇 초 뒤 다시 눌러 주세요."); return; }
      if (!navigator.onLine) { toast("📴 인터넷이 끊겨 있어 말로 적기가 되지 않습니다. 글로 적어 주시면 기기에 보관했다가 연결되면 올립니다."); return; }
      if (!this.recognition) { toast("말로 적기는 크롬(Chrome)이나 엣지(Edge)에서 됩니다. 글로 적어 주셔도 됩니다."); return; }
      window.speechSynthesis?.cancel();
      this.targetId = targetId; this.btnId = btnId;
      this.finalText = ($(targetId)?.value || "").trim();
      this.active = true; this.ui(true); this.restarts = 0; this.keepAwake(true);
      clearInterval(this._saveT); this._saveT = setInterval(() => this.active && Draft.save(this.targetId), 5000);
      this.diagLog = []; this.diag("버튼 누름");
      try { this.recognition.start(); } catch (e) { this.diag("시작 실패: " + e.message); }
      this.heard = false;
      clearTimeout(this._silenceTimer);
      this._silenceTimer = setTimeout(() => { if (this.active && !this.heard) toast(this.diagLog.includes("소리 들림") ? "말씀이 글로 바뀌지 않습니다. 조금 더 크고 또박또박 말씀해 주세요." : "마이크에 소리가 들어오지 않습니다. 노션·줌·카카오톡 등 다른 프로그램이 마이크를 쓰고 있으면 끄고 다시 눌러 주세요."); }, 9000);
    },
    stop() {
      this.active = false; clearTimeout(this._restartT); clearInterval(this._saveT); this.keepAwake(false);
      if (this.targetId && $(this.targetId)) Draft.save(this.targetId, true);
      try { this.dict ? this.dict.stop() : this.recognition?.stop(); } catch {}
      if (this.media && this.media.state === "recording") { this.media.pause(); this.seconds += (Date.now() - this.startedAt) / 1000; }
      this.ui(false);
    },
    // 저장할 때: 녹음 파일을 마무리해서 돌려줌 (없으면 null)
    async finish(targetId) {
      if (this.active) this.stop();
      if (!this.media || this.targetId !== targetId) { this.discard(); return null; }
      const m = this.media;
      const done = new Promise((res) => (m.onstop = res));
      try { m.stop(); } catch {}
      await done;
      const blob = new Blob(this.chunks, { type: m.mimeType || "audio/webm" });
      const out = blob.size > 0 ? { blob, seconds: Math.round(this.seconds), type: m.mimeType || "audio/webm" } : null;
      this.cleanup(); return out;
    },
    discard() { if (this.active) this.stop(); else if (this.targetId && $(this.targetId)) Draft.save(this.targetId, true); try { this.media?.state !== "inactive" && this.media?.stop(); } catch {} this.cleanup(); this.targetId = null; },
    cleanup() { this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; this.media = null; this.chunks = []; this.seconds = 0; },
    ui(on) {
      const b = $(this.btnId); if (!b) return;
      b.classList.toggle("bg-[#B91C1C]", !on); b.classList.toggle("bg-[#1D4ED8]", on); b.classList.toggle("pulse-ring", on);
      b.querySelector("[data-icon]").textContent = on ? "⏹️" : "🎙️";
      b.querySelector("[data-label]").textContent = on ? "말씀 다 했어요 (멈추기)" : "말씀 시작하기";
      const st = document.querySelector(`[data-rec-status="${this.targetId}"]`); if (st) st.classList.toggle("hidden", !on);
    },
  };
  // 말씀 임시저장: 받아쓰는 동안·글을 고치는 동안 기기(localStorage)에 바로, 서버(story_drafts)에는 20초마다.
  // 화면이 꺼지거나 브라우저가 닫혀도 다시 열면 되살림. 저장하면 지움.
  const Draft = {
    ctx: {}, _last: {}, _timer: {},
    key(t) { return S.book && t ? `${S.book.id}:${S.personId || ""}:${t}:${this.ctx[t] || ""}` : null; },
    ls(k) { return "storybook_draft:" + k; },
    save(t, now) {
      const k = this.key(t), el = $(t); if (!k || !el || el.disabled) return;
      const text = el.value.trim() ? el.value : null;
      try { text ? localStorage.setItem(this.ls(k), JSON.stringify({ text, at: Date.now() })) : localStorage.removeItem(this.ls(k)); } catch {}
      this.remote(k, text, now);
    },
    remote(k, text, now) {
      if (!useSupabase || !S.user || !S.book) return;
      const bookId = S.book.id;
      const go = () => {
        this._last[k] = Date.now();
        const p = text == null ? db.from("story_drafts").delete().eq("user_id", S.user.id).eq("draft_key", k)
          : db.from("story_drafts").upsert({ user_id: S.user.id, book_id: bookId, draft_key: k, body: text, updated_at: new Date().toISOString() });
        p.then(({ error }) => error && console.warn("임시저장(서버) 실패:", error.message));
      };
      clearTimeout(this._timer[k]);
      if (now || Date.now() - (this._last[k] || 0) > 20000) go(); else this._timer[k] = setTimeout(go, 20000);
    },
    put(k, text) { if (!k) return; try { localStorage.setItem(this.ls(k), JSON.stringify({ text, at: Date.now() })); } catch {} this.remote(k, text, true); },
    drop(k) { if (!k) return; clearTimeout(this._timer[k]); try { localStorage.removeItem(this.ls(k)); } catch {} if (useSupabase && S.user) db.from("story_drafts").delete().eq("user_id", S.user.id).eq("draft_key", k).then(() => {}); },
    clear(t) {
      const k = this.key(t); if (!k) return;
      clearTimeout(this._timer[k]); try { localStorage.removeItem(this.ls(k)); } catch {}
      if (useSupabase && S.user) db.from("story_drafts").delete().eq("user_id", S.user.id).eq("draft_key", k).then(() => {});
    },
    async restore(t) {
      const k = this.key(t), el = $(t); if (!k || !el || el.value.trim()) return;
      let best = null;
      try { best = JSON.parse(localStorage.getItem(this.ls(k)) || "null"); } catch {}
      if (useSupabase && S.user) {
        try {
          const { data } = await db.from("story_drafts").select("body,updated_at").eq("user_id", S.user.id).eq("draft_key", k).maybeSingle();
          if (data?.body && (!best || new Date(data.updated_at).getTime() > best.at)) best = { text: data.body, at: new Date(data.updated_at).getTime() };
        } catch {}
      }
      if (!best?.text || $(t) !== el || el.value.trim()) return;
      el.value = best.text;
      const note = document.querySelector(`[data-draft-note="${t}"]`);
      if (t === "answer-input" && canTell()) { if (await autoSave()) { renderInterview(); toast("지난번에 저장되지 않은 말씀을 찾아 자동으로 저장했습니다."); } return; }
      if (note) { note.textContent = `⚠️ 저장하지 않은 말씀을 되살렸습니다 (${new Date(best.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}). 확인하시고 저장 버튼을 눌러 주세요.`; note.classList.remove("hidden"); }
    },
    // 이 책·이 분의 구술 임시저장 중 가장 최근 것의 질문 id
    async findQuestion() {
      if (!S.book) return null;
      const pre = `${S.book.id}:${S.personId || ""}:answer-input:`;
      let best = null;
      try {
        for (const k of Object.keys(localStorage)) {
          if (!k.startsWith("storybook_draft:" + pre)) continue;
          const d = JSON.parse(localStorage.getItem(k) || "null");
          if (d?.text && (!best || d.at > best.at)) best = { q: k.slice(("storybook_draft:" + pre).length), at: d.at };
        }
      } catch {}
      if (useSupabase && S.user) {
        try {
          const { data } = await db.from("story_drafts").select("draft_key,updated_at").eq("user_id", S.user.id).eq("book_id", S.book.id).like("draft_key", pre + "%").order("updated_at", { ascending: false }).limit(1);
          const r = data?.[0]; if (r && (!best || new Date(r.updated_at).getTime() > best.at)) best = { q: r.draft_key.slice(pre.length), at: 0 };
        } catch {}
      }
      return best?.q || null;
    },
    flushAll() { for (const t of Object.keys(this.ctx)) if ($(t)) this.save(t, true); },
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) Draft.flushAll();
    else if (Rec.active && Rec.recognition && !Rec.dict) { Rec.keepAwake(true); Rec.restarts = 0; Rec.restartLater(); }
  });
  window.addEventListener("pagehide", () => Draft.flushAll());
  let draftInputT = null;
  function draftInput(t) { clearTimeout(draftInputT); draftInputT = setTimeout(() => Draft.save(t), 800); }
  // 보낼 말씀 대기열: 말씀은 먼저 기기(localStorage)에 넣고 서버로 올림. 인터넷이 끊겨 있으면 기기에 두었다가
  // 다시 연결되는 순간(online 이벤트·30초마다·책 열 때) 자동으로 올림. 말씀 id 를 기기에서 정해 두 번 올라가지 않음.
  const Outbox = {
    KEY: "storybook_outbox",
    all() { try { return JSON.parse(localStorage.getItem(this.KEY) || "[]"); } catch { return []; } },
    set(list) { try { localStorage.setItem(this.KEY, JSON.stringify(list)); } catch {} this.badge(); },
    add(item) { const l = this.all(); l.push(item); this.set(l); },
    pendingFor(qid, photoId) { return this.all().filter((x) => x.row && (qid ? x.row.question_id === qid : x.row.photo_id === photoId) && x.userId === S.user?.id).map((x) => x.row); },
    busy: false, lastErr: "",
    isNetErr(e) { return !navigator.onLine || /fetch|network|load failed|timeout|offline/i.test(String(e?.message || e)); },
    // 올리기. 결과: "sent" 다 올림 / "queued" 기기에 남음
    async flush() {
      if (this.busy) { await new Promise((r) => setTimeout(r, 300)); return this.all().length ? "queued" : "sent"; }
      if (!S.user || !this.all().length) return "sent";
      if (!navigator.onLine) { this.badge(); return "queued"; }
      this.busy = true; this.badge();
      if (useSupabase) { try { await db.auth.getSession(); } catch {} } // 오래 끊겨 있었으면 로그인 갱신 먼저
      let sentAny = 0;
      try {
        for (const item of this.all()) {
          if (item.userId !== S.user.id) continue; // 다른 계정이 남긴 것은 그 계정이 로그인했을 때 올림
          const { error } = await db.from("stories").insert(item.row);
          if (error && !(error.code === "23505" || /duplicate/i.test(error.message))) {
            this.lastErr = error.message; console.warn("말씀 올리기 실패:", error.message);
            if (this.isNetErr(error)) break; else continue;
          }
          if (item.markQ) {
            const cq = S.questions.find((x) => x.id === item.markQ);
            if (cq && cq.status !== "answered") await markQ(cq, "answered").catch(() => {});
          }
          this.set(this.all().filter((x) => x.row.id !== item.row.id)); sentAny++;
        }
      } finally { this.busy = false; this.badge(); }
      if (sentAny && this.wasQueued) { this.wasQueued = false; toast(`✓ 기기에 보관했던 말씀 ${sentAny}개를 올렸습니다.`); if (S.tab === "interview") renderInterview(); else if (S.tab === "archive") renderArchive(); }
      return this.all().some((x) => x.userId === S.user.id) ? "queued" : "sent";
    },
    badge() {
      let b = document.getElementById("net-badge");
      if (!b) { b = document.createElement("div"); b.id = "net-badge"; b.className = "fixed top-2 right-2 z-[55] px-3 py-1.5 rounded-xl text-sm font-bold shadow"; document.body.appendChild(b); }
      const n = this.all().filter((x) => !S.user || x.userId === S.user.id).length;
      const off = !navigator.onLine;
      if (!off && !n) { b.classList.add("hidden"); return; }
      b.classList.remove("hidden");
      b.style.background = off ? "#7F1D1D" : "#1E3A8A"; b.style.color = "#fff";
      b.textContent = off ? `📴 인터넷 끊김${n ? ` · 기기에 보관 ${n}개` : ""}` : this.busy ? `⏫ 올리는 중 ${n}개` : `⏳ 올릴 말씀 ${n}개`;
    },
  };
  window.addEventListener("online", () => { Outbox.badge(); Outbox.flush(); });
  window.addEventListener("offline", () => Outbox.badge());
  setInterval(() => { if (Outbox.all().length) Outbox.flush(); }, 30000);
  // 말씀 한 건 저장 (대기열 거쳐서). 반환: "sent" | "queued"
  async function saveStoryRow(row, markQid) {
    row = { id: uuid(), told_at: new Date().toISOString(), recorded_by: S.user.id, audio_file_id: null, audio_seconds: null, ...row };
    Outbox.add({ row, markQ: markQid || null, userId: S.user.id, at: Date.now() });
    const r = await Outbox.flush();
    if (r === "queued" && Outbox.all().some((x) => x.row.id === row.id)) {
      Outbox.wasQueued = true;
      toast(navigator.onLine ? "지금 서버에 올리지 못해 기기에 보관했습니다. 자동으로 다시 올립니다." : "📴 인터넷이 끊겨 기기에 보관했습니다. 연결되면 자동으로 올립니다.");
      return "queued";
    }
    return "sent";
  }
  async function uploadAudio(audio) {
    if (!audio) return { audio_file_id: null, audio_seconds: null };
    const ext = audio.type.includes("mp4") ? "m4a" : audio.type.includes("ogg") ? "ogg" : "webm";
    const path = `${S.user.id}/${uuid()}.${ext}`;
    const { error } = await db.storage.from("audio").upload(path, audio.blob, { contentType: audio.type });
    if (error) { console.error(error); toast("목소리 파일은 올리지 못했습니다. 글은 저장합니다."); return { audio_file_id: null, audio_seconds: null }; }
    return { audio_file_id: path, audio_seconds: audio.seconds };
  }
  function micBlock(targetId, placeholder, rows = 5) {
    const btnId = "mic-" + targetId;
    return `
      <div class="flex items-center justify-between mb-2">
        <span data-rec-status="${targetId}" class="hidden text-red-600 font-bold text-lg animate-pulse">● 지금 말씀을 듣고 있습니다...</span>
      </div>
      <p data-draft-note="${targetId}" class="hidden mb-2 p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 font-bold"></p>
      <textarea id="${targetId}" rows="${rows}" placeholder="${esc(placeholder)}" oninput="App.draftInput('${targetId}')"
        class="a-text w-full p-5 rounded-2xl bg-[#FAF6F0] border-2 border-[#E2D5C3] focus:border-[#B45309] focus:bg-white focus:outline-none text-[#1F1916] resize-none"></textarea>
      <button id="${btnId}" onclick="App.mic('${targetId}','${btnId}')"
        class="mt-4 w-full py-6 px-6 rounded-2xl bg-[#B91C1C] text-white font-black text-2xl sm:text-3xl shadow-lg flex items-center justify-center gap-3 transition">
        <span data-icon class="text-3xl sm:text-4xl">🎙️</span><span data-label>말씀 시작하기</span>
      </button>
      <p data-rec-diag="${targetId}" class="mt-2 text-sm text-[#8C6D53] text-center"></p>
      <p class="mt-2 text-base sm:text-lg text-[#6B5B4E] text-center">${Rec.supported() ? "버튼을 누르시고 말씀하신 뒤, 끝나면 한 번 더 눌러주세요." : "※ 말로 적기는 크롬·엣지 브라우저에서 됩니다. 글로 적어 주셔도 됩니다."}</p>`;
  }

  function speak(text) {
    if (!("speechSynthesis" in window)) return toast("이 브라우저는 소리 내어 읽기를 지원하지 않습니다.");
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.lang = "ko-KR"; u.rate = 0.88; speechSynthesis.speak(u);
  }

  // ---------------------------------------------------------------- 로그인
  async function start() {
    Rec.init();
    setFont(savedFont() || "m");
    try { window.claude?.use?.("dictation").then((d) => d && Rec.useDictation(d)).catch(() => {}); } catch {}
    if (!useSupabase) $("demo-badge").classList.remove("hidden");
    setupApp();
    const { data } = await db.auth.getSession();
    if (data.session) return onLogin(data.session.user);
    // 인터넷이 끊긴 채 앱을 열면 로그인 갱신을 못 하므로, 기기에 남은 로그인 정보로 보관본을 보여 줌
    if (useSupabase && !navigator.onLine) {
      try { const ref = new URL(cfg.SUPABASE_URL).hostname.split(".")[0]; const u = JSON.parse(localStorage.getItem(`sb-${ref}-auth-token`) || "null")?.user; if (u) { toast("📴 인터넷이 끊겨 있어 마지막으로 본 내용으로 엽니다."); return onLogin(u); } } catch {}
    }
    renderLogin();
    db.auth.onAuthStateChange((_e, session) => { if (session && !S.user) onLogin(session.user); });
  }
  function renderLogin() {
    $("tabs").classList.add("hidden");
    $("view").innerHTML = `
      <section class="card p-8 flex flex-col gap-4">
        <h2 class="serif text-2xl font-bold text-[#4A3525]">로그인</h2>
        <p class="text-lg text-[#6B5B4E]">가족도 어르신도 이메일만 넣으시면 로그인 링크를 보내 드립니다. 비밀번호는 필요 없습니다. 메일의 링크를 누르면 이 화면으로 돌아옵니다.</p>
        <p class="text-base text-[#8C6D53]">어르신께서는 가족이 [설정]에 적어 둔 이메일로 로그인하시면 바로 어르신 화면이 열립니다.</p>
        <input id="login-email" type="email" class="field" placeholder="예: family@example.com">
        <button class="btn btn-main text-xl py-4" onclick="App.sendLogin()">로그인 링크 받기</button>
        <div id="otp-box" class="hidden flex flex-col gap-3 pt-3 border-t border-[#E2D5C3]">
          <p class="text-lg text-[#4A3525]"><b>앱으로 설치해 쓰시면</b> 메일의 링크 대신, 메일에 적힌 <b>숫자</b>를 여기에 넣어 주세요. (아이폰은 꼭 이렇게 해야 앱에 로그인됩니다)</p>
          <input id="login-code" inputmode="numeric" autocomplete="one-time-code" class="field text-2xl tracking-widest text-center" placeholder="메일의 숫자">
          <button class="btn btn-brown text-xl py-4" onclick="App.verifyCode()">숫자로 로그인</button>
        </div>
      </section>`;
  }
  async function sendLogin() {
    const email = $("login-email").value.trim();
    if (!email) return toast("이메일을 입력해 주세요.");
    const { error } = await db.auth.signInWithOtp({ email, options: { emailRedirectTo: location.href.split("#")[0] } });
    if (error) return toast("보내지 못했습니다: " + error.message);
    toast("메일함에서 로그인 링크를 누르시거나, 메일의 숫자를 넣어 주세요.");
    $("otp-box")?.classList.remove("hidden");
  }
  async function verifyCode() {
    const email = $("login-email").value.trim(), token = $("login-code").value.replace(/\D/g, "");
    if (!email || token.length < 6) return toast("이메일과 메일에 적힌 숫자를 넣어 주세요.");
    const { data, error } = await db.auth.verifyOtp({ email, token, type: "email" });
    if (error) return toast("숫자가 맞지 않거나 시간이 지났습니다. 링크를 다시 받아 주세요.");
    if (data.session && !S.user) onLogin(data.session.user);
  }
  async function onLogin(user) {
    S.user = user;
    if (useSupabase) $("btn-logout").classList.remove("hidden");
    await loadBooks();
    const last = localStorage.getItem("storybook_last_book");
    const b = S.books.find((x) => x.id === last) || (S.books.length === 1 ? S.books[0] : null);
    if (b) await openBook(b.id); else renderHome();
  }
  async function logout() { navigator.serviceWorker?.controller?.postMessage("clear-api"); await db.auth.signOut(); location.reload(); }

  // ---------------------------------------------------------------- 📲 앱(홈 화면 설치)
  let installEvt = null;
  const isStandalone = () => window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  function setupApp() {
    if ("serviceWorker" in navigator && !inPreview && (location.protocol === "https:" || location.hostname === "localhost")) {
      navigator.serviceWorker.register("sw.js").catch((e) => console.warn("서비스 워커 등록 실패:", e));
    }
    window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; $("btn-install")?.classList.remove("hidden"); });
    window.addEventListener("appinstalled", () => { installEvt = null; $("btn-install")?.classList.add("hidden"); toast("📲 이야기책 앱을 설치했습니다. 홈 화면에서 여세요."); });
    if (!inPreview && !isStandalone() && isIOS()) $("btn-install")?.classList.remove("hidden");
  }
  async function installApp() {
    if (installEvt) { installEvt.prompt(); const r = await installEvt.userChoice.catch(() => null); if (r?.outcome === "accepted") $("btn-install")?.classList.add("hidden"); installEvt = null; return; }
    openModal(`${modalHead("📲 이야기책 앱 설치", "홈 화면에 아이콘을 만들어 앱처럼 씁니다. 인터넷이 끊겨도 열립니다.")}
      <div class="p-5 overflow-y-auto space-y-4 text-lg">${installGuide()}</div>`);
  }
  function installGuide() {
    return `<div class="bg-[#FAF6F0] p-4 rounded-xl"><b>🍎 아이폰·아이패드 (사파리)</b>
        <ol class="list-decimal ml-6 mt-2 space-y-1"><li>사파리로 이 주소를 엽니다.</li><li>아래(아이패드는 위) 가운데 <b>공유 버튼 ⬆️</b>을 누릅니다.</li><li><b>홈 화면에 추가</b>를 누르고 오른쪽 위 <b>추가</b>.</li><li>홈 화면의 <b>이야기책</b> 아이콘으로 엽니다. 처음 한 번은 메일의 <b>숫자</b>로 로그인합니다.</li></ol></div>
      <div class="bg-[#FAF6F0] p-4 rounded-xl"><b>🤖 안드로이드 (크롬·삼성 인터넷)</b>
        <ol class="list-decimal ml-6 mt-2 space-y-1"><li>위쪽 <b>📲 앱 설치</b> 버튼이 보이면 누르고 <b>설치</b>.</li><li>버튼이 없으면 오른쪽 위 <b>⋮ 메뉴 → 앱 설치</b>(또는 홈 화면에 추가).</li></ol></div>
      <div class="bg-[#FAF6F0] p-4 rounded-xl"><b>💻 PC (크롬·엣지)</b>
        <p class="mt-2">주소창 오른쪽 끝의 <b>설치 아이콘(모니터에 화살표)</b>을 누릅니다.</p></div>
      <p class="text-base text-[#6B5B4E]">새 버전은 인터넷이 연결된 상태로 앱을 열면 자동으로 반영됩니다. 따로 업데이트하실 필요가 없습니다.</p>`;
  }

  // ---------------------------------------------------------------- 책 고르기 / 만들기
  async function loadBooks() {
    const mem = await q(db.from("book_members").select("*").eq("profile_id", S.user.id));
    const ids = mem.map((m) => m.book_id);
    S.books = ids.length ? await q(db.from("books").select("*").in("id", ids).order("created_at")) : [];
    S.books.forEach((b) => (b.my_role = mem.find((m) => m.book_id === b.id)?.role));
    // 어르신 본인 계정: 내가 연결된 어르신(people.profile_id)이 나오는 책
    const me = await q(db.from("people").select("*").eq("profile_id", S.user.id));
    if (me.length) {
      const bp = await q(db.from("book_people").select("*").in("person_id", me.map((p) => p.id)));
      const extra = bp.map((x) => x.book_id).filter((id) => !ids.includes(id));
      if (extra.length) {
        const eb = await q(db.from("books").select("*").in("id", [...new Set(extra)]));
        eb.forEach((b) => { b.my_role = "elder"; b.elder_person_id = bp.find((x) => x.book_id === b.id).person_id; });
        S.books = S.books.concat(eb);
      }
    }
  }
  function goHome() { if (!S.user) return; autoSave(); Rec.discard(); S.book = null; localStorage.removeItem("storybook_last_book"); $("hdr-title").textContent = "이야기책"; renderHome(); }
  function renderHome() {
    $("tabs").classList.add("hidden");
    $("view").innerHTML = `
      <h2 class="serif text-2xl font-bold text-[#4A3525]">우리 가족 이야기책</h2>
      <div class="flex flex-col gap-3">
        ${S.books.map((b) => `
          <button onclick="App.openBook('${b.id}')" class="card p-5 text-left hover:border-[#B45309]">
            <div class="text-sm font-bold text-[#8C6D53]">${esc(LABEL.purpose[b.purpose])} · ${esc(LABEL.bookStatus[b.status])} · ${b.my_role === "elder" ? "어르신 본인" : "내 권한: " + esc(LABEL.role[b.my_role] || "")}</div>
            <div class="serif text-2xl font-bold mt-1">${esc(b.title)}</div>
            ${b.subtitle ? `<div class="text-[#6B5B4E]">${esc(b.subtitle)}</div>` : ""}
          </button>`).join("") || `<p class="text-lg text-[#6B5B4E]">아직 책이 없습니다. 아래에서 첫 책을 만들어 주세요.${useSupabase ? " 가족이 초대해 줬다면 초대받은 책이 여기에 보입니다." : ""}</p>`}
      </div>
      <section class="card p-6 flex flex-col gap-3">
        <h3 class="text-xl font-bold text-[#4A3525]">➕ 새 책 만들기</h3>
        <label class="font-bold">책 제목 (가제)</label><input id="nb-title" class="field" placeholder="예: 아버님 자서전">
        <label class="font-bold">어떤 책인가요?</label>
        <select id="nb-purpose" class="field">${Object.entries(LABEL.purpose).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
        <div class="grid sm:grid-cols-3 gap-3">
          <div><label class="font-bold">어르신 성함</label><input id="nb-name" class="field" placeholder="예: 김철수"></div>
          <div><label class="font-bold">부르는 호칭</label><input id="nb-honor" class="field" placeholder="예: 아버님"></div>
          <div><label class="font-bold">태어난 해 (선택)</label><input id="nb-birth" type="number" class="field" placeholder="1944"></div>
        </div>
        <label class="flex items-center gap-2 text-base"><input id="nb-template" type="checkbox" checked class="w-5 h-5"> 기본 장 4개와 질문 예시를 넣어 주세요</label>
        <button class="btn btn-main text-xl py-4" onclick="App.createBook()">책 만들기</button>
      </section>`;
  }

  // 기본 장·질문 (설계도 AI 생성 전까지 쓰는 예시). {호칭} 은 화면에서 바뀜.
  const TEMPLATE = [
    ["고향과 어린 시절", ["어린 시절 자라나신 고향 마을의 풍경은 어떠했나요? 지금도 눈을 감으면 가장 먼저 떠오르는 장소나 골목길이 있다면 들려주세요.",
      "어릴 적 함께 지내던 부모님이나 형제자매, 집안 어른들과의 기억 중 마음속에 가장 따뜻하게 남아 있는 장면이 있으신가요?"]],
    ["학창 시절과 청춘의 꿈", ["학창 시절의 기억 중 가장 인상 깊었던 일이나, 지금도 가끔 생각나는 선생님·친구 이야기가 있다면 들려주세요.",
      "젊은 시절 품으셨던 꿈이나, 사회에 첫발을 내디디며 겪으셨던 기억에 남는 경험이 있으신가요?"]],
    ["가정을 이루고 살아온 세월", ["배우자분과 처음 인연을 맺으셨을 때의 기억이나, 결혼식을 올리고 새 가정을 꾸리시던 때의 이야기를 들려주세요.",
      "자녀들을 키우시면서 가장 보람찼던 순간이나, 바쁜 세월 속에서도 가족과 함께 웃었던 소중한 기억이 있다면 말씀해 주세요."]],
    ["인생의 지혜와 남기고 싶은 말씀", ["지나온 세월을 돌아보실 때, 스스로에게 가장 칭찬해 주고 싶은 일이나 뿌듯하게 여기시는 순간은 언제인가요?",
      "사랑하는 자녀와 손주들, 그리고 후손들에게 꼭 전해주고 싶은 삶의 지혜나 당부의 말씀이 있다면 한 말씀 남겨주세요."]],
  ];
  async function createBook() {
    const title = $("nb-title").value.trim(), name = $("nb-name").value.trim();
    if (!title || !name) return toast("책 제목과 어르신 성함을 넣어 주세요.");
    const honorific = $("nb-honor").value.trim(), birth = parseInt($("nb-birth").value) || null;
    const book = await q(db.from("books").insert({ title, purpose: $("nb-purpose").value, owner_id: S.user.id }).select().single(), "책 만들기 실패");
    const person = await q(db.from("people").insert({ name, default_honorific: honorific, birth_year: birth, created_by: S.user.id }).select().single(), "어르신 등록 실패");
    await q(db.from("book_people").insert({ book_id: book.id, person_id: person.id, role: "main" }));
    if ($("nb-template").checked) {
      for (let i = 0; i < TEMPLATE.length; i++) {
        const ch = await q(db.from("chapters").insert({ book_id: book.id, title: TEMPLATE[i][0], sort_order: i + 1 }).select().single());
        await q(db.from("questions").insert(TEMPLATE[i][1].map((text, j) => ({ book_id: book.id, chapter_id: ch.id, text, source: "blueprint", sort_order: j + 1 }))));
      }
    }
    await loadBooks(); await openBook(book.id); toast("책을 만들었습니다!");
  }

  async function openBook(id) {
    S.book = S.books.find((b) => b.id === id);
    if (!S.book) return renderHome();
    localStorage.setItem("storybook_last_book", id);
    $("hdr-title").textContent = S.book.title;
    S.elderPreview = null;
    await loadBookData();
    if (S.book.my_role === "elder") { S.personId = S.book.elder_person_id; if (!savedFont()) setFont("l"); }
    S.qIndex = 0; Outbox.flush();
    // 저장 못 한 말씀이 있으면 그 질문으로 바로 감
    const dq = await Draft.findQuestion();
    if (dq) { const i = visibleQuestions().findIndex((x) => x.id === dq); if (i >= 0) { S.qIndex = i; setTimeout(() => toast("저장하지 않은 말씀이 있어 그 질문을 열었습니다."), 300); } }
    setTab(S.tab || "interview");
  }
  async function loadBookData() {
    const bp = await q(db.from("book_people").select("*").eq("book_id", S.book.id));
    const people = bp.length ? await q(db.from("people").select("*").in("id", bp.map((x) => x.person_id))) : [];
    S.people = bp.map((x) => ({ ...people.find((p) => p.id === x.person_id), role: x.role, honorific: x.honorific })).filter((p) => p.id);
    if (!S.people.some((p) => p.id === S.personId)) S.personId = S.people[0]?.id || null;
    S.chapters = await q(db.from("chapters").select("*").eq("book_id", S.book.id).order("sort_order"));
    const qs = await q(db.from("questions").select("*").eq("book_id", S.book.id).order("sort_order").order("created_at"));
    const chOrder = (cid) => { const i = S.chapters.findIndex((c) => c.id === cid); return i < 0 ? 999 : i; };
    S.questions = qs.sort((a, b) => chOrder(a.chapter_id) - chOrder(b.chapter_id) || a.sort_order - b.sort_order);
    // 말씀별 장 지정(이 책에서만). 없으면 질문의 장을 따름
    S.storyCh = {};
    if (!isElder()) (await q(db.from("story_chapters").select("*").eq("book_id", S.book.id))).forEach((r) => (S.storyCh[r.story_id] = r.chapter_id));
    // 말씀 고친 글·지움 표시(이 책에서만). 원래 말씀(stories)은 그대로 보존
    S.storyEd = {};
    if (!isElder()) (await q(db.from("story_edits").select("*").eq("book_id", S.book.id))).forEach((r) => (S.storyEd[r.story_id] = r));
  }
  const shownText = (st) => S.storyEd?.[st.id]?.edited_text ?? st.transcript;
  const isEdited = (st) => S.storyEd?.[st.id]?.edited_text != null;
  const isHidden = (st) => !!S.storyEd?.[st.id]?.hidden;
  async function putStoryEdit(storyId, patch) {
    const cur = S.storyEd[storyId] || { edited_text: null, hidden: false };
    const row = { book_id: S.book.id, story_id: storyId, edited_text: cur.edited_text, hidden: cur.hidden, edited_by: S.user.id, updated_at: new Date().toISOString(), ...patch };
    await q(db.from("story_edits").delete().eq("book_id", S.book.id).eq("story_id", storyId));
    await q(db.from("story_edits").insert(row), "저장 실패");
    S.storyEd[storyId] = row;
  }
  async function openEditStory(storyId) {
    const st = (await bookStories(true)).find((x) => x.id === storyId); if (!st) return;
    const hist = await q(db.from("story_revisions").select("*").eq("book_id", S.book.id).eq("story_id", storyId).order("created_at"));
    openModal(`${modalHead("✏️ 말씀 고치기", "고친 글은 이 책에만 쓰이고, 원래 말씀은 그대로 보관됩니다.")}
      <div class="p-5 overflow-y-auto space-y-4">
        <textarea id="edit-text" rows="10" class="field a-text">${esc(shownText(st))}</textarea>
        <input id="edit-reason" class="field" placeholder="고친 이유 (선택, 예: '형님이 아니라 동생' 말씀)">
        <div class="flex flex-wrap gap-2">
          <button class="btn btn-main" onclick="App.saveStoryEdit('${st.id}')">고친 글 저장</button>
          ${isEdited(st) ? `<button class="btn btn-soft" onclick="App.revertStoryEdit('${st.id}')">원래 말씀으로 되돌리기</button>` : ""}
        </div>
        <details class="bg-white rounded-xl p-3 border border-[#E2D5C3]"><summary class="cursor-pointer font-bold text-[#5C4033]">📜 원래 말씀 (${fmtDate(st.told_at)})</summary><p class="mt-2 whitespace-pre-wrap">${esc(st.transcript)}</p></details>
        ${hist.length ? `<details class="bg-white rounded-xl p-3 border border-[#E2D5C3]"><summary class="cursor-pointer font-bold text-[#5C4033]">🕘 고친 기록 (${hist.length})</summary>
          ${hist.map((h) => `<div class="mt-2 text-sm border-t pt-2"><b>${fmtDate(h.created_at)}</b>${h.reason ? ` · ${esc(h.reason)}` : ""}<p class="whitespace-pre-wrap text-[#6B5B4E]">${esc(h.after_text ?? "(원래 말씀으로 되돌림)")}</p></div>`).join("")}</details>` : ""}
      </div>`);
  }
  async function saveStoryEdit(storyId) {
    const st = (await bookStories(true)).find((x) => x.id === storyId);
    const text = $("edit-text").value.trim();
    if (!text) return toast("내용이 비어 있습니다. 지우려면 [지우기]를 써 주세요.");
    const before = shownText(st);
    if (text === before) { closeModal(); return; }
    await putStoryEdit(storyId, { edited_text: text === st.transcript ? null : text });
    await q(db.from("story_revisions").insert({ book_id: S.book.id, story_id: storyId, before_text: before, after_text: text, reason: $("edit-reason").value.trim() || null, changed_by: S.user.id }));
    closeModal(); toast("고친 글을 저장했습니다."); rerender();
  }
  async function revertStoryEdit(storyId) {
    const st = (await bookStories(true)).find((x) => x.id === storyId);
    await putStoryEdit(storyId, { edited_text: null });
    await q(db.from("story_revisions").insert({ book_id: S.book.id, story_id: storyId, before_text: shownText(st), after_text: null, reason: "원래 말씀으로 되돌림", changed_by: S.user.id }));
    closeModal(); toast("원래 말씀으로 되돌렸습니다."); rerender();
  }
  async function hideStory(storyId) {
    if (!(await ask("이 말씀을 지울까요? 📚 모음 맨 아래 '지운 말씀'에서 언제든 되살릴 수 있습니다."))) return;
    await putStoryEdit(storyId, { hidden: true }); toast("말씀을 지웠습니다."); rerender();
  }
  async function restoreStory(storyId) { await putStoryEdit(storyId, { hidden: false }); toast("말씀을 되살렸습니다."); rerender(); }
  function rerender() { if (!$("modal").classList.contains("hidden") && S.tab === "photos") return; setTab(S.tab); }
  function storyTools(st) {
    if (!canEdit()) return "";
    return `<button onclick="App.openEditStory('${st.id}')" class="text-[#1E6B43] font-bold underline">✏️ 고치기</button>
      <button onclick="App.hideStory('${st.id}')" class="text-red-700 font-bold underline">🗑 지우기</button>`;
  }
  // 이 책에서 이 말씀이 들어가는 장 id (null = 장 미정). 우선순위: 말씀별 지정 → 질문의 장
  function storyChapter(st) {
    if (st.id in (S.storyCh || {})) return S.storyCh[st.id];
    return S.questions.find((x) => x.id === st.question_id)?.chapter_id || null;
  }
  async function moveStory(storyId, chapterId) {
    chapterId = chapterId || null;
    await q(db.from("story_chapters").delete().eq("book_id", S.book.id).eq("story_id", storyId));
    await q(db.from("story_chapters").insert({ book_id: S.book.id, story_id: storyId, chapter_id: chapterId }), "옮기기 실패");
    S.storyCh[storyId] = chapterId;
    toast(chapterId ? "말씀을 옮겼습니다." : "말씀을 '장 미정'으로 옮겼습니다.");
    renderArchive();
  }
  async function moveQuestion(qid, chapterId) {
    await q(db.from("questions").update({ chapter_id: chapterId || null }).eq("id", qid), "옮기기 실패");
    await loadBookData();
    toast(chapterId ? "질문을 다른 장으로 옮겼습니다. 이 질문의 말씀도 함께 옮겨집니다." : "질문을 '장 미정'으로 옮겼습니다.");
    S.qIndex = Math.max(0, visibleQuestions().findIndex((x) => x.id === qid));
    renderInterview();
  }
  async function deleteChapter(cid) {
    const c = S.chapters.find((x) => x.id === cid); if (!c) return;
    const nq = S.questions.filter((x) => x.chapter_id === cid).length;
    if (!(await ask(`'${c.title}' 장을 지울까요? 이 장의 질문 ${nq}개와 그 말씀은 지워지지 않고 '장 미정'으로 옮겨집니다.`))) return;
    await saveChapters(true);
    await q(db.from("questions").update({ chapter_id: null }).eq("chapter_id", cid));
    await q(db.from("story_chapters").update({ chapter_id: null }).eq("chapter_id", cid));
    await q(db.from("chapters").delete().eq("id", cid), "장 지우기 실패");
    await loadBookData();
    const rest = S.chapters.filter((x) => x.id !== cid);
    for (let k = 0; k < rest.length; k++) if (rest[k].sort_order !== k + 1) await q(db.from("chapters").update({ sort_order: k + 1 }).eq("id", rest[k].id));
    await loadBookData(); renderSettings(); toast("장을 지웠습니다. 질문과 말씀은 '장 미정'에 있습니다.");
  }
  function chapterSelect(selected, onchange, label = "장") {
    return `<label class="inline-flex items-center gap-1 text-sm font-bold text-[#6B5B4E]">📂 ${label}
      <select onchange="${onchange}" class="field !w-auto !py-1 !text-sm">${S.chapters.map((c, i) => `<option value="${c.id}" ${c.id === selected ? "selected" : ""}>제${i + 1}장. ${esc(c.title)}</option>`).join("")}
        <option value="" ${!selected ? "selected" : ""}>📥 장 미정</option></select></label>`;
  }
  const isElder = () => S.book?.my_role === "elder" || !!S.elderPreview;
  const canEdit = () => !S.elderPreview && ["owner", "editor"].includes(S.book?.my_role);
  const canTell = () => canEdit() || isElder(); // 말씀 저장 가능 (가족 주인·편집 또는 어르신 본인)
  async function markQ(cq, status) {
    if (canEdit()) await q(db.from("questions").update({ status }).eq("id", cq.id));
    else if (isElder()) await q(db.rpc("elder_mark_question", { qid: cq.id, new_status: status }));
    else return;
    cq.status = status;
  }

  function setTab(tab) {
    autoSave(); Rec.discard(); speechSynthesis?.cancel?.(); clearTimeout(aiPoll);
    if (isElder() && !["interview", "photos"].includes(tab)) tab = "interview";
    S.tab = tab;
    $("tabs").classList.remove("hidden");
    $("tabs").classList.toggle("grid-cols-4", !isElder()); $("tabs").classList.toggle("grid-cols-2", isElder());
    document.querySelectorAll('#tabs [data-tab="archive"], #tabs [data-tab="settings"]').forEach((b) => b.classList.toggle("hidden", isElder()));
    $("elder-banner")?.remove();
    if (S.elderPreview) $("tabs").insertAdjacentHTML("afterend", `<div id="elder-banner" class="max-w-3xl mx-auto mt-2 px-3 py-2 rounded-xl bg-[#FEF3C7] border border-[#F59E0B] text-[#92400E] font-bold flex items-center justify-between gap-2">👀 어르신 화면 미리보기 중 <button class="btn btn-brown text-sm" onclick="App.endElderPreview()">가족 화면으로</button></div>`);
    document.querySelectorAll("#tabs [data-tab]").forEach((b) => b.classList.toggle("tab-on", b.dataset.tab === tab));
    ({ interview: renderInterview, photos: renderPhotos, archive: renderArchive, settings: renderSettings })[tab]();
  }
  function personPicker(onchange = "App.pickPerson(this.value)") {
    if (S.people.length < 2 || isElder()) return "";
    return `<label class="flex items-center gap-2 text-lg font-bold text-[#4A3525]">말씀하시는 분
      <select class="field !w-auto" onchange="${onchange}">${S.people.map((p) => `<option value="${p.id}" ${p.id === S.personId ? "selected" : ""}>${esc(p.name)} (${esc(honor(p))})</option>`).join("")}</select></label>`;
  }
  function pickPerson(id) { autoSave(); S.personId = id; setTab(S.tab); }

  // ---------------------------------------------------------------- 🎙️ 구술
  function visibleQuestions() {
    // 지금 말씀하시는 분에게 맞는 질문 (특정인 지정 질문은 그분께만), 건너뛴 질문은 뒤로
    const list = S.questions.filter((x) => !x.person_id || x.person_id === S.personId);
    return [...list.filter((x) => x.status !== "skipped"), ...list.filter((x) => x.status === "skipped")];
  }
  async function renderInterview() {
    const list = visibleQuestions();
    const v = $("view");
    if (!S.people.length) { v.innerHTML = `<p class="text-lg">이 책에 어르신이 등록되어 있지 않습니다. ⚙️ 설정에서 먼저 등록해 주세요.</p>`; return; }
    if (!list.length) {
      v.innerHTML = `${personPicker()}<section class="card p-8 text-center text-xl">아직 여쭐 질문이 없습니다.<br><br>
        ${canEdit() ? `<button class="btn btn-amber text-lg" onclick="App.openAddQuestion()">➕ 가족 질문 추가</button>` : ""}</section>`;
      return;
    }
    if (S.qIndex >= list.length) S.qIndex = list.length - 1;
    const cq = list[S.qIndex];
    const ch = S.chapters.find((c) => c.id === cq.chapter_id);
    let prev = [];
    try { prev = (await q(db.from("stories").select("*").eq("question_id", cq.id).order("told_at"))).filter((x) => !isHidden(x)); } catch {}
    const sentIds = new Set(prev.map((x) => x.id));
    prev = [...prev, ...Outbox.pendingFor(cq.id).filter((x) => !sentIds.has(x.id)).map((x) => ({ ...x, _pending: true }))];
    if (S.prevQid !== cq.id) { S.prevQid = cq.id; S.prevOpen = false; }
    Draft.ctx["answer-input"] = cq.id;
    if (cq.status === "pending" && canTell()) markQ(cq, "asked").catch(() => {});
    let photo = null;
    if (cq.photo_id) photo = (await q(db.from("photos").select("*").eq("id", cq.photo_id)))[0];

    v.innerHTML = `
      ${personPicker()}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="px-3 py-2 rounded-xl bg-[#4A3525] text-white font-bold">${S.qIndex + 1} / ${list.length}</span>
          <select onchange="App.jumpToChapter(this.value)" aria-label="장 고르기" class="px-3 py-2 rounded-xl bg-[#EFE4D4] text-[#5C4033] font-bold text-lg border border-[#D8C7B0] max-w-full">
            ${S.chapters.map((c, i) => { const n = list.filter((x) => x.chapter_id === c.id).length; return `<option value="${c.id}" ${ch && c.id === ch.id ? "selected" : ""}>제${i + 1}장. ${esc(c.title)} (${n || "질문 없음"})</option>`; }).join("")}
            ${list.some((x) => !x.chapter_id) ? `<option value="" ${!ch ? "selected" : ""}>장 미정 (${list.filter((x) => !x.chapter_id).length})</option>` : ""}
          </select>
        </div>
        <button onclick="App.speakQ()" class="btn btn-amber text-lg">🔊 질문 다시 듣기</button>
      </div>
      <section class="card p-6 sm:p-8">
        <div class="flex items-center justify-between mb-2 gap-2 flex-wrap">
          <span class="font-bold text-[#8C6D53]">오늘 여쭙는 말씀</span>
          <span class="flex gap-1.5">
            ${cq.source !== "blueprint" ? `<span class="px-2.5 py-0.5 rounded-lg bg-[#FEF3C7] text-[#92400E] text-sm font-bold border border-[#F59E0B]">✨ ${esc(cq.source === "ai" && cq.from_story_id ? "AI 꼬리 질문" : LABEL.source[cq.source])}</span>` : ""}
            ${cq.status === "answered" ? `<span class="px-2.5 py-0.5 rounded-lg bg-green-50 text-green-800 text-sm font-bold border border-green-300">답변됨</span>` : ""}
            ${cq.status === "skipped" ? `<span class="px-2.5 py-0.5 rounded-lg bg-gray-100 text-gray-700 text-sm font-bold border">건너뜀</span>` : ""}
          </span>
        </div>
        ${photo ? `<img data-bucket="photos" data-path="${esc(photo.storage_path || photo.thumbnail_path)}" class="w-full max-h-[50vh] object-contain rounded-2xl bg-[#F3ECE0] mb-4" alt="">` : ""}
        <p id="q-text" class="q-text serif font-bold text-[#1F1916] tracking-tight">${esc(fill(cq.text))}</p>
        ${canEdit() ? `<div class="mt-3">${chapterSelect(cq.chapter_id, `App.moveQuestion('${cq.id}', this.value)`, "이 질문의 장 (말씀도 함께 옮김)")}</div>` : ""}
      </section>
      <section class="card p-6 sm:p-8 !border-[#D8C7B0]">
        <div class="text-xl font-bold text-[#5C4033] mb-1">📝 ${esc(honor(curPerson()))}께서 말씀하신 내용</div>
        ${micBlock("answer-input", "아래 빨간색 [말씀 시작하기] 버튼을 누르시고 편하게 옛날이야기를 들려주세요. 말씀하신 내용이 이곳에 큰 글씨로 적힙니다.")}
        <p class="text-sm text-[#6B5B4E] mt-2">💾 말씀은 [멈추기]를 누르거나 다른 질문·화면으로 넘어갈 때 자동으로 저장됩니다. 받아쓰는 도중에도 몇 초마다 임시로 보관됩니다.</p>
        <details class="mt-3 text-base"><summary class="cursor-pointer text-[#6B5B4E]">시기·장소 적기 (선택)</summary>
          <div class="grid sm:grid-cols-2 gap-3 mt-2"><input id="ans-period" class="field" placeholder="시기 (예: 1965년 봄, 스무 살 때)"><input id="ans-place" class="field" placeholder="장소 (예: 부산 영도)"></div>
        </details>
      </section>
      <section class="grid grid-cols-1 sm:grid-cols-3 gap-3 pb-4">
        <button onclick="App.prevQ()" class="btn btn-soft text-xl py-5">⬅️ 이전 질문</button>
        <button onclick="App.skipQ()" class="btn btn-soft text-xl py-5">건너뛰기</button>
        <button onclick="App.nextQ()" class="btn btn-main text-xl py-5">다음 질문 ➡️</button>
      </section>
      ${prev.length ? `<section id="prev-box" class="card p-5 !border-[#C9DDCF] prev-box${S.prevOpen ? " open" : ""}">
        <div class="font-bold text-[#1E6B43] mb-2">📝 전에 하신 말씀 (${prev.length})${prev.length > 1 ? ` <span class="text-sm font-normal text-[#6B5B4E]">· 최근 말씀부터</span>` : ""}</div>
        ${prev.slice().reverse().map((s, i) => `<div class="prev-item${i ? " prev-more" : ""} bg-[#F4FAF6] p-3 rounded-xl mb-2"><p class="prev-text text-lg whitespace-pre-wrap">${esc(shownText(s))}</p><div class="text-sm text-[#6B5B4E] mt-1">${fmtDate(s.told_at)}${s._pending ? " · ⏳ 기기에 보관 중 (연결되면 올라감)" : `${isEdited(s) ? " · ✏️ 다듬음" : ""} ${storyTools(s)}`}</div></div>`).join("")}
        <button onclick="App.togglePrev()" class="btn btn-soft w-full py-3 mt-1" id="prev-toggle">${S.prevOpen ? "▲ 접기" : `▼ 전체 보기${prev.length > 1 ? ` (${prev.length}개)` : ""}`}</button>
        <p class="text-sm text-[#6B5B4E] mt-2">더 하실 말씀이 있으면 위에서 [말씀 시작하기]로 남기시면 새 기록으로 더해집니다. (원본은 고치지 않습니다)</p>
      </section>` : ""}
      ${canEdit() ? `<div class="flex justify-center pb-6"><button onclick="App.openAddQuestion()" class="btn btn-amber">➕ 가족 질문 추가</button></div>` : ""}`;
    hydrateMedia(v);
    Draft.restore("answer-input");
  }
  function togglePrev() {
    S.prevOpen = !S.prevOpen;
    const box = $("prev-box"); if (!box) return;
    box.classList.toggle("open", S.prevOpen);
    const n = box.querySelectorAll(".prev-item").length;
    $("prev-toggle").textContent = S.prevOpen ? "▲ 접기" : `▼ 전체 보기${n > 1 ? ` (${n}개)` : ""}`;
  }
  function speakQ() { const t = $("q-text"); if (t) speak(t.textContent); }
  // 자동 저장: 마이크를 멈추거나, 다른 질문·화면으로 넘어갈 때, 지난번 못 저장한 말씀을 되살렸을 때 바로 말씀으로 저장.
  // 글자를 화면에서 즉시 떼어 와서(스냅샷) 저장하므로 여러 번 불려도 두 번 저장되지 않음.
  let saveChain = Promise.resolve(false);
  function autoSave() {
    const el = $("answer-input");
    if (!el || !S.book || !canTell()) return saveChain;
    if (Rec.active && Rec.targetId === "answer-input") Rec.stop();
    const text = el.value.trim(), qid = Draft.ctx["answer-input"], cq = S.questions.find((x) => x.id === qid);
    if (!text || !cq) return saveChain;
    const snap = { text, cq, personId: S.personId, key: Draft.key("answer-input"),
      period: $("ans-period")?.value.trim() || null, place: $("ans-place")?.value.trim() || null };
    Draft.put(snap.key, el.value);
    el.value = ""; Rec.finalText = "";
    const run = async () => {
      const storyId = uuid();
      const r = await saveStoryRow({ id: storyId, person_id: snap.personId, question_id: snap.cq.id, photo_id: snap.cq.photo_id || null, transcript: snap.text,
        period_text: snap.period, place_text: snap.place }, snap.cq.id);
      Draft.drop(snap.key); // 대기열(기기)에 들어갔으므로 임시보관은 지움
      if (r === "sent") { toast(`✓ ${honor(curPerson())}의 말씀을 자동으로 저장했습니다.`); startFollowup(snap.cq.id, storyId); }
      return true;
    };
    return (saveChain = saveChain.then(run, run));
  }
  // 🤖 꼬리 질문: 말씀이 서버에 저장되면(오프라인 보관이면 생략) AI 가 이어 여쭐 질문 1개를 만들어
  // 방금 질문 바로 뒤에 넣음. [다음 질문]을 누르면 그 질문으로 감. 한 질문에 한 번만 부름.
  S.fq = {};
  function startFollowup(qid, storyId) {
    if (!useSupabase || S.fq[qid]) return;
    S.fq[qid] = (async () => {
      try {
        const call = db.functions.invoke("book-ai", { body: { mode: "followup", book_id: S.book.id, story_id: storyId } });
        const r = await Promise.race([call, new Promise((res) => setTimeout(() => res({ data: null }), 30000))]);
        const nq = r?.data?.question;
        if (nq && !S.questions.some((x) => x.id === nq.id)) await loadBookData();
        return nq || null;
      } catch { return null; }
    })();
  }
  async function waitFollowup(qid) {
    const p = S.fq[qid]; if (!p) return null;
    let done = false; p.then(() => (done = true));
    await new Promise((res) => setTimeout(res, 50));
    if (!done) $("view").insertAdjacentHTML("afterbegin", `<div id="fq-wait" class="card p-5 text-xl font-bold text-[#92400E] text-center">🤖 방금 말씀을 듣고 이어서 여쭐 말씀을 생각하고 있어요...</div>`);
    try { return await p; } finally { $("fq-wait")?.remove(); }
  }
  // 마이크를 멈추면 바로 저장하고 같은 질문에 머묾 (더 하실 말씀은 새 기록으로 이어짐)
  async function onMicStopped(t) {
    if (t === "answer-input") { if (await autoSave()) renderInterview(); }
    else if (t === "photo-comment" && Draft.ctx["photo-comment"] && $("photo-comment")?.value.trim()) savePhotoComment(Draft.ctx["photo-comment"]);
  }
  async function nextQ() {
    const curQ = visibleQuestions()[S.qIndex];
    await autoSave(); Rec.discard();
    const fq = curQ ? await waitFollowup(curQ.id) : null;
    if (fq) {
      const i = visibleQuestions().findIndex((x) => x.id === fq.id);
      if (i >= 0 && visibleQuestions()[i].status !== "answered") { S.qIndex = i; renderInterview(); return; }
    }
    const list = visibleQuestions();
    if (S.qIndex < list.length - 1) S.qIndex++; else toast("마지막 질문입니다. 📚 모음에서 모인 말씀을 보실 수 있습니다.");
    renderInterview();
  }
  async function skipQ() {
    if (await autoSave()) return nextQ(); // 말씀이 있었으면 건너뛰기 대신 저장하고 다음으로
    const list = visibleQuestions(), cq = list[S.qIndex];
    Rec.discard();
    let moved = false;
    if (canTell() && !["answered", "skipped"].includes(cq.status)) { await markQ(cq, "skipped"); moved = true; }
    // 건너뛴 질문은 맨 뒤로 가므로 같은 자리에 다음 질문이 옴
    S.qIndex = Math.min(moved ? S.qIndex : S.qIndex + 1, visibleQuestions().length - 1);
    renderInterview();
  }
  // 장을 고르면 그 장에서 아직 답하지 않은 첫 질문으로 (모두 답했으면 그 장 첫 질문)
  async function jumpToChapter(cid) {
    await autoSave(); Rec.discard();
    const list = visibleQuestions(), inCh = list.filter((x) => (x.chapter_id || "") === cid);
    const target = inCh.find((x) => x.status !== "answered") || inCh[0];
    if (target) { S.qIndex = list.indexOf(target); renderInterview(); return; }
    renderInterview();
    if (canEdit()) { toast("이 장에는 아직 질문이 없습니다. 질문을 넣어 주세요."); openAddQuestion({ chapterId: cid || null }); }
    else toast("이 장에는 아직 질문이 없습니다.");
  }
  async function prevQ() { await autoSave(); Rec.discard(); if (S.qIndex > 0) { S.qIndex--; renderInterview(); } else toast("첫 번째 질문입니다."); }

  function chapterOptions(selected) {
    return `<option value="">장 미정</option>` + S.chapters.map((c, i) => `<option value="${c.id}" ${c.id === selected ? "selected" : ""}>제${i + 1}장. ${esc(c.title)}</option>`).join("");
  }
  function modalHead(title, sub = "") {
    return `<div class="p-5 bg-[#F3ECE0] border-b border-[#E2D5C3] flex items-start justify-between gap-2">
      <div><h2 class="serif text-2xl font-bold text-[#4A3525]">${title}</h2>${sub ? `<p class="text-[#6B5B4E] mt-1">${sub}</p>` : ""}</div>
      <button onclick="App.closeModal()" class="text-3xl font-bold text-[#6B5B4E] hover:text-black px-2">✕</button></div>`;
  }
  // opts: {fromStoryId, photoId, chapterId, presetText}
  function openAddQuestion(opts = {}) {
    Rec.discard();
    const family = S.questions.filter((x) => x.source !== "blueprint");
    openModal(`${modalHead(opts.fromStoryId ? "↪️ 이어서 여쭙기" : opts.photoId ? "📷 이 사진으로 질문 만들기" : "➕ 가족의 추가 질문 넣기", `${esc(honor(curPerson()))}께 여쭙고 싶은 질문을 등록해 두세요.`)}
      <div class="p-5 overflow-y-auto space-y-4">
        <div><label class="block font-bold mb-1">어느 장에 넣을까요?</label><select id="nq-chapter" class="field">${chapterOptions(opts.chapterId)}</select></div>
        ${S.people.length > 1 ? `<div><label class="block font-bold mb-1">누구께 여쭐까요?</label><select id="nq-person" class="field"><option value="">모두</option>${S.people.map((p) => `<option value="${p.id}" ${p.id === S.personId ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></div>` : ""}
        <div><label class="block font-bold mb-1">여쭙고 싶은 질문</label>
          <textarea id="nq-text" rows="3" class="field text-lg" placeholder="예: {호칭}, 젊은 시절 가장 좋아하셨던 노래는 무엇이었나요?">${esc(opts.presetText || "")}</textarea>
          <p class="text-sm text-[#6B5B4E] mt-1">{호칭} 이라고 쓰면 화면에서 "${esc(honor(curPerson()))}"로 바뀝니다.</p></div>
        <button onclick='App.addQuestion(${JSON.stringify({ fromStoryId: opts.fromStoryId || null, photoId: opts.photoId || null })})' class="btn w-full py-4 bg-[#D97706] hover:bg-[#B45309] text-white text-xl">이 질문 등록하기</button>
        ${!opts.fromStoryId && !opts.photoId ? `<div class="pt-3 border-t border-[#E2D5C3]"><h3 class="font-bold text-[#5C4033] mb-2">📌 가족이 넣은 질문 (${family.length})</h3>
          <div class="space-y-2">${family.map((x) => `<div class="bg-white p-3 rounded-xl border border-[#D8C7B0] flex items-start justify-between gap-2">
            <div class="flex-1 cursor-pointer" onclick="App.jumpToQ('${x.id}')"><div class="text-xs font-bold text-[#8C6D53]">${esc(LABEL.source[x.source])} · ${esc(LABEL.qStatus[x.status])}</div><div class="text-sm">${esc(fill(x.text))}</div></div>
            ${x.status === "pending" ? `<button onclick="App.deleteQuestion('${x.id}')" class="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 text-xs font-bold border border-red-200">삭제</button>` : ""}
          </div>`).join("") || `<p class="text-sm text-[#6B5B4E]">아직 없습니다.</p>`}</div></div>` : ""}
      </div>`);
  }
  async function addQuestion(opts) {
    const text = $("nq-text").value.trim();
    if (!text) return toast("질문 내용을 입력해 주세요.");
    const chapter_id = $("nq-chapter").value || null;
    const maxOrder = Math.max(0, ...S.questions.filter((x) => x.chapter_id === chapter_id).map((x) => x.sort_order));
    const row = await q(db.from("questions").insert({
      book_id: S.book.id, chapter_id, person_id: $("nq-person")?.value || null, text,
      source: opts.fromStoryId ? "followup" : opts.photoId ? "photo" : "family",
      from_story_id: opts.fromStoryId, photo_id: opts.photoId, sort_order: maxOrder + 1,
    }).select().single(), "질문 등록 실패");
    closeModal(); await loadBookData();
    toast("질문이 등록되었습니다!");
    jumpToQ(row.id);
  }
  async function deleteQuestion(id) {
    await q(db.from("questions").delete().eq("id", id)); await loadBookData(); openAddQuestion(); toast("질문을 지웠습니다.");
  }
  async function jumpToQ(id) {
    await autoSave();
    const qq = S.questions.find((x) => x.id === id);
    if (qq?.person_id) S.personId = qq.person_id;
    closeModal(); S.tab = "interview";
    S.qIndex = Math.max(0, visibleQuestions().findIndex((x) => x.id === id));
    setTab("interview");
  }

  // ---------------------------------------------------------------- 📷 사진
  async function bookPhotos() {
    // 이 책 어르신이 나오는 사진 + 내가 올렸지만 아직 아무도 표시 안 한 사진
    const ids = S.people.map((p) => p.id);
    const links = ids.length ? await q(db.from("photo_people").select("*").in("person_id", ids)) : [];
    const mine = await q(db.from("photos").select("*").eq("uploaded_by", S.user.id));
    const photoIds = [...new Set(links.map((l) => l.photo_id))];
    const linked = photoIds.length ? await q(db.from("photos").select("*").in("id", photoIds)) : [];
    const allLinks = [...linked, ...mine].length ? await q(db.from("photo_people").select("*").in("photo_id", [...new Set([...linked, ...mine].map((p) => p.id))])) : [];
    const untagged = mine.filter((p) => !allLinks.some((l) => l.photo_id === p.id));
    const map = new Map(); [...linked, ...untagged].forEach((p) => map.set(p.id, p));
    const photos = [...map.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return { photos, links: allLinks };
  }
  async function renderPhotos() {
    const v = $("view");
    v.innerHTML = `<p class="text-lg text-[#6B5B4E]">사진을 불러오는 중...</p>`;
    const { photos, links } = await bookPhotos();
    const ids = photos.map((p) => p.id);
    const stories = ids.length ? await q(db.from("stories").select("*").in("photo_id", ids)) : [];
    v.innerHTML = `
      ${personPicker()}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="serif text-2xl font-bold text-[#4A3525]">📷 사진 이야기 <span class="text-lg text-[#8C6D53]">(${photos.length}장)</span></h2>
        ${canEdit() ? `<label class="btn btn-main text-lg cursor-pointer">＋ 사진 올리기<input id="photo-input" type="file" accept="image/*" multiple class="hidden" onchange="App.uploadPhotos(this.files)"></label>` : ""}
      </div>
      <p class="text-[#6B5B4E]">사진을 누르면 크게 보이고, ${esc(honor(curPerson()))}께서 그 사진에 대해 하신 말씀을 남길 수 있습니다.</p>
      <div id="upload-progress" class="hidden card p-4 text-lg font-bold text-[#4A3525]"></div>
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">
        ${photos.map((p) => {
          const n = stories.filter((s) => s.photo_id === p.id && !isHidden(s)).length;
          const who = links.filter((l) => l.photo_id === p.id).map((l) => S.people.find((x) => x.id === l.person_id)?.name).filter(Boolean);
          return `<button onclick="App.openPhoto('${p.id}')" class="card overflow-hidden text-left hover:border-[#B45309] !rounded-2xl">
            <img data-bucket="photos" data-path="${esc(p.thumbnail_path || p.storage_path)}" class="w-full aspect-square object-cover bg-[#F3ECE0]" alt="">
            <div class="p-2.5 text-sm">
              <div class="font-bold truncate">${esc([p.period_text, p.place_text].filter(Boolean).join(" · ") || "시기·장소 미정")}</div>
              <div class="text-[#6B5B4E] truncate">${who.length ? esc(who.join(", ")) : "사진 속 인물 미표시"}</div>
              <div class="mt-1 ${n ? "text-[#1E6B43]" : "text-[#B45309]"} font-bold">💬 말씀 ${n}개</div>
            </div></button>`;
        }).join("") || `<p class="col-span-full text-lg text-[#6B5B4E] py-10 text-center">아직 사진이 없습니다. 옛날 사진을 휴대폰으로 찍어 올려 주세요.</p>`}
      </div>`;
    hydrateMedia(v);
  }

  async function readImage(file) {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch {
      bmp = await new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = rej; img.src = URL.createObjectURL(file); });
    }
    const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
    const scale = Math.min(1, 480 / Math.max(w, h));
    const c = document.createElement("canvas"); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const thumb = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.82));
    return { w, h, thumb };
  }
  async function uploadPhotos(files) {
    if (!files?.length) return;
    const box = $("upload-progress"); box.classList.remove("hidden");
    let ok = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      box.textContent = `사진 올리는 중... (${i + 1} / ${files.length}) ${f.name}`;
      try {
        const { w, h, thumb } = await readImage(f);
        const id = uuid(), ext = (f.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
        const orig = `${S.user.id}/${id}/original.${ext}`, tpath = `${S.user.id}/${id}/thumb.jpg`;
        let r = await db.storage.from("photos").upload(orig, f, { contentType: f.type || "image/jpeg" }); if (r.error) throw r.error;
        r = await db.storage.from("photos").upload(tpath, thumb, { contentType: "image/jpeg" }); if (r.error) throw r.error;
        await q(db.from("photos").insert({ id, storage_path: orig, thumbnail_path: tpath, original_name: f.name, width: w, height: h, uploaded_by: S.user.id }));
        if (S.personId) await q(db.from("photo_people").insert({ photo_id: id, person_id: S.personId }));
        ok++;
      } catch (e) { console.error(e); toast(`${f.name}: 올리지 못했습니다 (${e.message || "이미지를 읽을 수 없음"})`); }
    }
    box.classList.add("hidden");
    if (ok) toast(`사진 ${ok}장을 올렸습니다.`);
    renderPhotos();
  }

  async function openPhoto(id) {
    Rec.discard();
    Draft.ctx["photo-comment"] = id;
    const p = (await q(db.from("photos").select("*").eq("id", id)))[0];
    if (!p) return toast("사진을 찾지 못했습니다.");
    const links = await q(db.from("photo_people").select("*").eq("photo_id", id));
    const stories = (await q(db.from("stories").select("*").eq("photo_id", id).order("told_at"))).filter((x) => !isHidden(x));
    const recorders = await nameMap(stories.map((s) => s.recorded_by));
    const tellers = await peopleMap(stories.map((s) => s.person_id));
    const longSide = Math.max(p.width || 0, p.height || 0);
    // 300dpi 기준: 반면(약 12cm) 이상 인쇄하려면 긴 변 1400px 이상 권장
    const resNote = !longSide ? "" : longSide >= 2400 ? "✅ 전면 인쇄도 충분한 크기" : longSide >= 1400 ? "🟡 반면·본문 속 인쇄에 적당" : "⚠️ 작은 사진 — 본문 속 작게만 권장";
    const ed = canEdit() ? "" : "disabled";
    openModal(`${modalHead("📷 사진 이야기", esc(p.original_name))}
      <div class="p-5 overflow-y-auto space-y-5">
        <img data-bucket="photos" data-path="${esc(p.storage_path || p.thumbnail_path)}" class="w-full max-h-[55vh] object-contain rounded-2xl bg-[#F3ECE0]" alt="">
        <div class="text-sm text-[#6B5B4E]">${p.width ? `${p.width}×${p.height}px · ` : ""}${resNote}</div>

        <section class="card p-5 space-y-4 !border-[#C9DDCF]">
          <div class="text-xl font-bold text-[#1E6B43]">💬 이 사진에 대한 말씀 (${stories.length})</div>
          ${stories.map((s) => `<div class="bg-[#F4FAF6] p-4 rounded-xl">
              <p class="a-text whitespace-pre-wrap">${esc(shownText(s))}</p>
              ${s.audio_file_id ? `<audio controls preload="none" data-bucket="audio" data-path="${esc(s.audio_file_id)}" class="w-full mt-2"></audio>` : ""}
              <div class="text-sm text-[#6B5B4E] mt-1">${esc(tellers[s.person_id] || "")} 말씀 · ${fmtDate(s.told_at)} · 받아 적은 분 ${esc(recorders[s.recorded_by] || "")}
                ${canEdit() ? ` · <button class="underline" onclick="App.followUp('${s.id}')">↪️ 이어서 여쭙기</button>` : ""}</div>
            </div>`).join("") || `<p class="text-lg text-[#6B5B4E]">아직 말씀이 없습니다. 사진을 보여 드리며 "이 사진은 언제, 어디서 찍으신 거예요?" 하고 여쭤 보세요.</p>`}
          ${canTell() ? `<div class="pt-2 border-t border-[#C9DDCF]">
              ${personPicker("App.pickPersonSilently(this.value)")}
              <div class="text-lg font-bold text-[#5C4033] my-2">＋ 새 말씀 남기기</div>
              ${micBlock("photo-comment", "이 사진을 보시며 떠오르는 이야기를 말씀해 주세요.", 4)}
              <button onclick="App.savePhotoComment('${p.id}')" class="btn btn-main w-full text-xl py-4 mt-3">이 말씀 저장하기</button>
            </div>` : ""}
        </section>

        <section class="card p-5 space-y-3">
          <div class="text-xl font-bold text-[#4A3525]">🗂️ 사진 정보</div>
          <div class="grid sm:grid-cols-2 gap-3">
            <div><label class="font-bold">시기</label><input id="ph-period" ${ed} class="field" value="${esc(p.period_text)}" placeholder="예: 1975년 가을"></div>
            <div><label class="font-bold">장소</label><input id="ph-place" ${ed} class="field" value="${esc(p.place_text)}" placeholder="예: 부산 해운대"></div>
          </div>
          <div><label class="font-bold">사진 속 어르신</label>
            ${S.people.map((x) => { const l = links.find((k) => k.person_id === x.id); return `<div class="flex items-center gap-2 mt-2 flex-wrap">
              <label class="flex items-center gap-2 text-lg min-w-[8rem]"><input type="checkbox" ${ed} class="w-5 h-5" data-tag-person="${x.id}" ${l ? "checked" : ""}> ${esc(x.name)}</label>
              <input class="field flex-1 !py-2" ${ed} data-tag-pos="${x.id}" value="${esc(l?.position_note)}" placeholder="사진 속 위치 (예: 뒷줄 왼쪽 두 번째)"></div>`; }).join("")}
          </div>
          <div><label class="font-bold">함께 있는 다른 분</label><input id="ph-others" ${ed} class="field" value="${esc(p.others_text)}" placeholder="예: 큰아들, 이웃 박씨 아저씨"></div>
          ${canEdit() ? `<div class="flex flex-wrap gap-2">
            <button onclick="App.savePhotoInfo('${p.id}')" class="btn btn-brown">사진 정보 저장</button>
            <button onclick="App.openAddQuestion({photoId:'${p.id}', presetText:'{호칭}, 이 사진은 언제 어디서 찍으신 건가요? 함께 계신 분들은 누구신가요?'})" class="btn btn-amber">📷 이 사진으로 질문 만들기</button>
            ${!stories.length && p.uploaded_by === S.user.id ? `<button onclick="App.deletePhoto('${p.id}')" class="btn bg-red-50 text-red-700 border border-red-200">사진 지우기</button>` : ""}
          </div>` : ""}
        </section>
      </div>`);
    hydrateMedia($("modal-box"));
    Draft.restore("photo-comment");
  }
  function pickPersonSilently(id) { S.personId = id; }
  async function savePhotoComment(photoId) {
    const text = $("photo-comment").value.trim();
    if (!text) return toast("말씀 내용을 적거나 [말씀 시작하기]를 눌러 주세요.");
    Rec.discard(); $("photo-comment").value = "";
    const r = await saveStoryRow({ person_id: S.personId, photo_id: photoId, transcript: text });
    Draft.clear("photo-comment");
    if (r === "sent") toast("사진 이야기가 저장되었습니다!");
    openPhoto(photoId); if (S.tab === "photos") renderPhotos();
  }
  async function savePhotoInfo(photoId) {
    await q(db.from("photos").update({
      period_text: $("ph-period").value.trim() || null, place_text: $("ph-place").value.trim() || null, others_text: $("ph-others").value.trim() || null,
    }).eq("id", photoId), "저장 실패");
    const links = await q(db.from("photo_people").select("*").eq("photo_id", photoId));
    for (const x of S.people) {
      const on = document.querySelector(`[data-tag-person="${x.id}"]`).checked;
      const pos = document.querySelector(`[data-tag-pos="${x.id}"]`).value.trim() || null;
      const had = links.find((l) => l.person_id === x.id);
      if (on && !had) await q(db.from("photo_people").insert({ photo_id: photoId, person_id: x.id, position_note: pos }));
      else if (on && had && had.position_note !== pos) await q(db.from("photo_people").update({ position_note: pos }).eq("photo_id", photoId).eq("person_id", x.id));
      else if (!on && had) await q(db.from("photo_people").delete().eq("photo_id", photoId).eq("person_id", x.id));
    }
    toast("사진 정보를 저장했습니다.");
    if (S.tab === "photos") renderPhotos();
  }
  async function deletePhoto(photoId) {
    if (!(await ask("이 사진을 지울까요?"))) return openPhoto(photoId);
    await q(db.from("photos").delete().eq("id", photoId)); closeModal(); renderPhotos(); toast("사진을 지웠습니다.");
  }

  // ---------------------------------------------------------------- 📚 모음
  async function nameMap(ids) {
    ids = [...new Set(ids.filter(Boolean))]; if (!ids.length) return {};
    const rows = await q(db.from("member_names").select("*").in("id", ids));
    return Object.fromEntries(rows.map((r) => [r.id, r.display_name]));
  }
  async function peopleMap(ids) {
    const m = Object.fromEntries(S.people.map((p) => [p.id, p.name]));
    const missing = [...new Set(ids.filter((i) => i && !m[i]))];
    if (missing.length) (await q(db.from("people").select("*").in("id", missing))).forEach((p) => (m[p.id] = p.name));
    return m;
  }
  async function bookStories(includeHidden = false) {
    const ids = S.people.map((p) => p.id);
    const all = ids.length ? await q(db.from("stories").select("*").in("person_id", ids).order("told_at")) : [];
    return includeHidden ? all : all.filter((x) => !isHidden(x));
  }
  function groupStories(stories) {
    const qMap = Object.fromEntries(S.questions.map((x) => [x.id, x]));
    const groups = S.chapters.map((c, i) => ({ title: `제${i + 1}장. ${c.title}`, chapter: c, items: [] }));
    const photoG = { title: "📷 사진 이야기 (장 미정)", items: [] }, etc = { title: "📥 장 미정 (나중에 분류)", items: [] };
    for (const s of stories) {
      const qq = qMap[s.question_id], cid = storyChapter(s);
      const g = cid ? groups.find((x) => x.chapter.id === cid) : null;
      (g || (s.photo_id ? photoG : etc)).items.push({ s, q: qq });
    }
    return [...groups, photoG, etc].filter((g) => g.items.length || g.chapter);
  }
  async function renderArchive() {
    const v = $("view");
    const allStories = await bookStories(true);
    const stories = allStories.filter((x) => !isHidden(x));
    const tellers = await peopleMap(stories.map((s) => s.person_id));
    const groups = groupStories(stories);
    S.archOpen ||= new Set(); S.archCards ||= new Set();
    const gkey = (g) => g.chapter ? g.chapter.id : g.title;
    v.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="serif text-2xl font-bold text-[#4A3525]">📚 모인 이야기 <span class="text-lg text-[#8C6D53]">(${stories.length}개)</span></h2>
        <div class="flex gap-2 flex-wrap">${canEdit() ? `<button onclick="App.openAi()" class="btn btn-main">🤖 AI 책 분석</button>` : ""}<button onclick="App.copyAll()" class="btn bg-[#B45309] text-white">📋 전체 복사</button><button onclick="App.downloadTxt()" class="btn btn-brown">💾 .txt 저장</button></div>
      </div>
      ${stories.length ? `<div class="flex gap-2 flex-wrap"><button onclick="App.archAll(true)" class="btn btn-soft">▼ 모두 펼치기</button><button onclick="App.archAll(false)" class="btn btn-soft">▲ 모두 접기</button></div>` : ""}
      ${groups.map((g) => {
        const min = g.chapter?.min_stories;
        const key = gkey(g);
        return `<section class="arch-sec${S.archOpen.has(key) ? " open" : ""}" data-key="${esc(key)}">
          <button type="button" onclick="App.archSec(this)" class="w-full text-left flex items-center justify-between gap-2 border-b-2 border-[#E2D5C3] pb-1 pt-1">
            <h3 class="serif text-xl font-bold text-[#5C4033]"><span class="arch-arrow">${S.archOpen.has(key) ? "▲" : "▼"}</span> ${esc(g.title)} <span class="text-base font-normal text-[#8C6D53]">(${g.items.length})</span></h3>
            ${min ? `<span class="text-sm font-bold ${g.items.length >= min ? "text-[#1E6B43]" : "text-[#B45309]"}">${g.items.length} / ${min} ${g.items.length >= min ? "· 준비 가능" : ""}</span>` : ""}
          </button>
          <div class="arch-body space-y-3 mt-3">
          ${g.items.map(({ s, q: qq }) => `<div class="arch-card card p-5 !rounded-2xl${S.archCards.has(s.id) ? " open" : ""}" data-id="${s.id}">
            <div class="text-sm font-bold text-[#8C6D53] flex justify-between gap-2 flex-wrap"><span>${esc(tellers[s.person_id])} 말씀</span><span>${fmtDate(s.told_at)}${s.audio_seconds ? ` · 🔊 ${s.audio_seconds}초` : ""}</span></div>
            ${qq ? `<p class="arch-q font-bold text-[#4A3525] mt-1">Q. ${esc(fill(qq.text))}</p>` : ""}
            ${s.photo_id ? `<button onclick="App.openPhoto('${s.photo_id}')" class="arch-more mt-2"><img data-bucket="photos" data-path="" data-photo="${s.photo_id}" class="h-24 rounded-lg bg-[#F3ECE0]" alt="사진"></button>` : ""}
            <div class="mt-2 bg-[#FAF6F0] p-3.5 rounded-xl"><p class="arch-text whitespace-pre-wrap leading-relaxed text-lg">${esc(shownText(s))}</p></div>
            <div class="arch-more">
            ${isEdited(s) ? `<details class="text-sm text-[#6B5B4E] mt-1"><summary class="cursor-pointer">✏️ 다듬은 글입니다 · 원래 말씀 보기</summary><p class="whitespace-pre-wrap mt-1">${esc(s.transcript)}</p></details>` : ""}
            ${[s.period_text, s.place_text].some(Boolean) ? `<div class="text-sm text-[#6B5B4E] mt-1">🕰️ ${esc([s.period_text, s.place_text].filter(Boolean).join(" · "))}</div>` : ""}
            ${s.audio_file_id ? `<audio controls preload="none" data-bucket="audio" data-path="${esc(s.audio_file_id)}" class="w-full mt-2"></audio>` : ""}
            ${canEdit() ? `<div class="mt-2 flex flex-wrap items-center gap-3">${chapterSelect(storyChapter(s), `App.moveStory('${s.id}', this.value)`, "이 말씀의 장")}<button onclick="App.followUp('${s.id}')" class="text-[#92400E] font-bold underline">↪️ 이어서 여쭙기</button>${storyTools(s)}</div>` : ""}
            </div>
            <button type="button" onclick="App.archCard(this)" class="arch-toggle mt-2 text-[#5C4033] font-bold underline">${S.archCards.has(s.id) ? "▲ 접기" : `▼ 펼쳐 보기${canEdit() ? " · 고치기" : ""}`}</button>
          </div>`).join("") || `<p class="text-[#6B5B4E]">아직 없습니다.</p>`}
          </div>
        </section>`;
      }).join("")}
      ${(() => { const hid = canEdit() ? allStories.filter(isHidden) : []; return hid.length ? `<details class="card p-5"><summary class="cursor-pointer font-bold text-[#6B5B4E]">🗑 지운 말씀 (${hid.length}) · 되살릴 수 있습니다</summary>
        ${hid.map((s) => `<div class="mt-3 border-t pt-3"><p class="whitespace-pre-wrap text-[#6B5B4E]">${esc(shownText(s))}</p><button onclick="App.restoreStory('${s.id}')" class="mt-1 text-[#1E6B43] font-bold underline">↩️ 되살리기</button></div>`).join("")}</details>` : ""; })()}`;
    // 사진 썸네일 경로 채우기
    const pids = [...new Set(stories.map((s) => s.photo_id).filter(Boolean))];
    if (pids.length) {
      const ph = await q(db.from("photos").select("*").in("id", pids));
      v.querySelectorAll("[data-photo]").forEach((el) => { const p = ph.find((x) => x.id === el.dataset.photo); el.dataset.path = p ? p.thumbnail_path || p.storage_path : ""; });
    }
    hydrateMedia(v);
  }
  function archSec(btn) {
    const sec = btn.closest(".arch-sec"), key = sec.dataset.key, open = !sec.classList.contains("open");
    sec.classList.toggle("open", open); open ? S.archOpen.add(key) : S.archOpen.delete(key);
    sec.querySelector(".arch-arrow").textContent = open ? "▲" : "▼";
  }
  function archCard(btn, force) {
    const card = btn.closest(".arch-card"), id = card.dataset.id, open = force ?? !card.classList.contains("open");
    card.classList.toggle("open", open); open ? S.archCards.add(id) : S.archCards.delete(id);
    btn.textContent = open ? "▲ 접기" : `▼ 펼쳐 보기${canEdit() ? " · 고치기" : ""}`;
  }
  function archAll(open) {
    document.querySelectorAll("#view .arch-sec").forEach((sec) => { if (sec.classList.contains("open") !== open) archSec(sec.querySelector("button")); });
    document.querySelectorAll("#view .arch-toggle").forEach((b) => archCard(b, open));
  }
  function followUp(storyId) {
    // 이어 묻기: 그 이야기의 질문과 같은 장에 넣음
    bookStories().then((all) => {
      const s = all.find((x) => x.id === storyId);
      const qq = S.questions.find((x) => x.id === s?.question_id);
      openAddQuestion({ fromStoryId: storyId, chapterId: qq?.chapter_id, photoId: s?.photo_id || null });
    });
  }
  async function exportText() {
    const stories = await bookStories();
    if (!stories.length) return "";
    const tellers = await peopleMap(stories.map((s) => s.person_id));
    let t = `[${S.book.title} - 구술 기록 ${new Date().toISOString().slice(0, 10)}]\n\n`;
    for (const g of groupStories(stories)) {
      if (!g.items.length) continue;
      t += `========================================\n${g.title}\n========================================\n`;
      g.items.forEach(({ s, q: qq }, i) => {
        t += `----------------------------------------\n[${tellers[s.person_id]}] (${fmtDate(s.told_at)})${s.period_text || s.place_text ? ` 〈${[s.period_text, s.place_text].filter(Boolean).join(", ")}〉` : ""}\n`;
        if (qq) t += `질문 ${i + 1}: ${fill(qq.text)}\n`;
        if (s.photo_id) t += `(사진에 대한 말씀)\n`;
        t += `\n말씀:\n${shownText(s)}\n\n`;
      });
    }
    return t;
  }
  async function copyAll() { const t = await exportText(); if (!t) return toast("복사할 이야기가 없습니다."); await navigator.clipboard.writeText(t); toast("전체 이야기를 복사했습니다."); }
  async function downloadTxt() {
    const t = await exportText(); if (!t) return toast("저장할 이야기가 없습니다.");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([t], { type: "text/plain;charset=utf-8" }));
    a.download = `${S.book.title}_구술기록_${new Date().toISOString().slice(0, 10)}.txt`; a.click(); URL.revokeObjectURL(a.href);
  }


  // ---------------------------------------------------------------- 🤖 AI 책 분석 · 맞춤 질문
  // 책 한 권의 말씀과 사진 전체를 서버(Supabase Edge Function "book-ai")에서 Claude 가 읽고,
  // 요약·인물·연표·사진 설명·빈칸 + 어르신 맞춤 질문을 만듭니다. AI 키는 서버 비밀에만 있습니다.
  let aiPoll = null;
  async function latestBlueprint() {
    return (await q(db.from("blueprints").select("*").eq("book_id", S.book.id).eq("is_current", true).limit(1)))[0] || null;
  }
  async function openAi() {
    clearTimeout(aiPoll);
    const v = $("view");
    v.innerHTML = `<p class="text-lg text-[#6B5B4E]">불러오는 중...</p>`;
    const bp = await latestBlueprint();
    const runs = useSupabase ? await q(db.from("ai_runs").select("*").eq("book_id", S.book.id).order("created_at", { ascending: false }).limit(1)) : [];
    const run = runs[0];
    v.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="serif text-2xl font-bold text-[#4A3525]">🤖 AI 책 분석 · 맞춤 질문</h2>
        <button class="btn btn-soft" onclick="App.setTab('archive')">← 모은 이야기로</button>
      </div>
      <section class="card p-6 space-y-3">
        <h3 class="text-xl font-bold text-[#4A3525]">🧭 이 어르신께 질문할 때 (질문 방식)</h3>
        <p class="text-[#6B5B4E]">AI 가 질문을 만들 때 꼭 지키는 이 책만의 규칙입니다. 적어 둔 만큼 질문이 어르신께 맞춰집니다.</p>
        <label class="font-bold">질문할 때 지켜 주세요</label>
        <textarea id="bp-rules" class="field" rows="3" placeholder="예: 경상도 말씨를 좋아하심. 손주 이야기를 하면 신이 나심. 짧게 여쭤야 함.">${esc(bp?.interview_rules)}</textarea>
        <label class="font-bold">피할 이야기 (AI 가 절대 묻지 않음)</label>
        <textarea id="bp-avoid" class="field" rows="2" placeholder="예: 큰아들 사고 이야기, 사업 실패">${esc(bp?.avoid_topics)}</textarea>
        <label class="flex items-center gap-2 text-lg font-bold"><input id="bp-autofq" type="checkbox" class="w-5 h-5" ${bp?.intake?.auto_followup === false ? "" : "checked"}> 말씀을 저장하면 AI 가 꼬리 질문을 만들어 바로 다음에 여쭙기</label>
        <button class="btn btn-brown" onclick="App.saveBlueprint()">질문 방식 저장</button>
      </section>
      <section class="card p-6 space-y-3">
        <h3 class="text-xl font-bold text-[#4A3525]">📖 책 전체 분석하기</h3>
        ${useSupabase ? `<p class="text-[#6B5B4E]">지금까지 모인 말씀과 사진을 모두 읽고 정리한 뒤, 다음 질문을 추천합니다. 1~3분쯤 걸립니다. Gemini 무료 사용량 안에서는 돈이 들지 않습니다.</p>
          <div class="flex flex-wrap items-center gap-2">
            ${personPicker("App.pickPersonSilently(this.value)")}
            <label class="font-bold">추천 질문 <select id="ai-count" class="field !w-auto">${[5, 10, 15, 20].map((n) => `<option ${n === 10 ? "selected" : ""}>${n}</option>`).join("")}</select>개</label>
            <button id="ai-go" class="btn btn-main text-lg" onclick="App.startAi()">🤖 분석 시작</button>
          </div>` : `<p class="text-[#B45309] font-bold">체험 모드(이 브라우저에만 저장)에서는 AI 분석을 할 수 없습니다. 실제 주소(namaxlim.github.io/storybook)에서 로그인해 주세요.</p>`}
        <div id="ai-status" class="text-lg font-bold text-[#92400E]"></div>
      </section>
      <div id="ai-result" class="space-y-4"></div>`;
    if (run) showRun(run);
  }
  async function saveBlueprint() {
    const rules = $("bp-rules").value.trim(), avoid = $("bp-avoid").value.trim() || null;
    const cur = await latestBlueprint();
    // 설계도는 고칠 때마다 새 판(version)으로 쌓아 둡니다 (예전 판은 is_current=false 로 남음)
    await q(db.from("blueprints").insert({ book_id: S.book.id, version: (cur?.version || 0) + 1, intake: { ...(cur?.intake || {}), auto_followup: $("bp-autofq").checked }, interview_rules: rules,
      writing_style: cur?.writing_style || "", avoid_topics: avoid, created_by: "family" }), "저장 실패");
    toast("질문 방식을 저장했습니다. 다음 질문부터 반영됩니다.");
  }
  async function startAi() {
    $("ai-go").disabled = true;
    $("ai-status").textContent = "AI 에게 자료를 보내는 중...";
    const { data, error } = await db.functions.invoke("book-ai", { body: { book_id: S.book.id, person_id: S.personId, count: +$("ai-count").value } });
    if (error || data?.error) {
      let msg = data?.error;
      try { msg = msg || (await error.context?.json?.())?.error; } catch {}
      $("ai-go").disabled = false; $("ai-status").textContent = "";
      return toast("분석을 시작하지 못했습니다: " + (msg || error?.message || ""));
    }
    if (data.already_running) toast("이 책 분석이 이미 진행 중이라 그 결과를 기다립니다.");
    pollRun(data.run_id, Date.now());
  }
  async function pollRun(id, t0) {
    const run = (await q(db.from("ai_runs").select("*").eq("id", id).limit(1)))[0];
    if (!$("ai-status")) return; // 다른 화면으로 나감
    if (run?.status === "running" && Date.now() - t0 < 8 * 60_000) {
      const sec = Math.round((Date.now() - t0) / 1000);
      $("ai-status").textContent = `AI 가 말씀 ${run.story_count ?? "…"}개, 사진 ${run.photo_count ?? "…"}장을 읽고 있습니다... (${sec}초)`;
      aiPoll = setTimeout(() => pollRun(id, t0), 4000);
      return;
    }
    $("ai-go") && ($("ai-go").disabled = false);
    $("ai-status").textContent = run?.status === "done" ? "✅ 분석이 끝났습니다." : `분석하지 못했습니다. ${run?.error || "시간이 너무 오래 걸렸습니다."}`;
    if (run?.status === "done") showRun(run);
  }
  function showRun(run) {
    const r = run.result, box = $("ai-result");
    if (!r || !box) { if (run.status === "error" && $("ai-status")) $("ai-status").textContent = `지난 분석 실패: ${run.error || ""}`; return; }
    const sec = (title, body) => body ? `<section class="card p-6 space-y-2"><h3 class="text-xl font-bold text-[#4A3525]">${title}</h3>${body}</section>` : "";
    const li = (arr, f) => arr?.length ? `<ul class="space-y-1.5 text-lg">${arr.map((x) => `<li>• ${f(x)}</li>`).join("")}</ul>` : "";
    const has = (t) => S.questions.some((x) => x.text.trim() === t.trim());
    box.innerHTML = `
      <p class="text-sm text-[#6B5B4E]">${fmtDate(run.created_at)} 분석 · 말씀 ${run.story_count ?? 0}개 · 사진 ${run.photo_count ?? 0}장 · ${esc(run.model || "")}</p>
      ${sec("💡 추천 질문", (r.questions || []).map((x, i) => `<div class="bg-[#FAF6F0] p-4 rounded-xl space-y-1">
          <div class="text-sm font-bold text-[#8C6D53]">${esc(LABEL.aiKind[x.kind] || x.kind)}${x.chapter ? ` · ${esc(x.chapter)}` : ""}</div>
          <p class="text-xl font-bold text-[#4A3525]">${esc(fill(x.text))}</p>
          <p class="text-[#6B5B4E]">왜? ${esc(x.reason)}</p>
          ${has(x.text) ? `<span class="font-bold text-[#1E6B43]">✓ 질문 목록에 들어 있음</span>` : `<button class="btn btn-amber" data-aiq="${i}" onclick="App.addAiQuestion('${run.id}', ${i}, this)">➕ 질문 목록에 넣기</button>`}
        </div>`).join(""))}
      ${sec("📝 책 전체 요약", `<p class="text-lg leading-relaxed whitespace-pre-wrap">${esc(r.summary)}</p>${r.themes?.length ? `<p class="mt-2">${r.themes.map((t) => `<span class="inline-block bg-[#F3ECE0] rounded-full px-3 py-1 mr-1 mb-1">#${esc(t)}</span>`).join("")}</p>` : ""}`)}
      ${sec("🕳️ 아직 비어 있는 이야기", li(r.gaps, (g) => `<b>${esc(g.chapter)}</b> — ${esc(g.missing)}`))}
      ${sec("👪 자주 나오는 사람", li(r.people, (p) => `<b>${esc(p.name)}</b>${p.relation ? ` (${esc(p.relation)})` : ""} — ${esc(p.note)}`))}
      ${sec("🕰️ 연표", li(r.timeline, (t) => `<b>${esc(t.when)}</b>${t.is_guess ? ` <span class="text-sm text-[#B45309]">(추정)</span>` : ""} — ${esc(t.event)}`))}
      ${sec("📍 장소", li(r.places, (p) => `<b>${esc(p.name)}</b> — ${esc(p.note)}`))}
      ${sec("📷 사진 읽기", r.photos?.length ? `<div class="grid sm:grid-cols-2 gap-3">${r.photos.map((p) => `<div class="flex gap-3 bg-[#FAF6F0] p-3 rounded-xl">
          ${p.photo_id ? `<button onclick="App.openPhoto('${p.photo_id}')"><img data-bucket="photos" data-path="" data-photo="${p.photo_id}" class="w-24 h-24 object-cover rounded-lg bg-[#F3ECE0]" alt=""></button>` : ""}
          <div><p>${esc(p.description)}</p>${p.links ? `<p class="text-sm text-[#6B5B4E] mt-1">${esc(p.links)}</p>` : ""}</div></div>`).join("")}</div>` : "")}`;
    box._run = run;
    const pids = (r.photos || []).map((p) => p.photo_id).filter(Boolean);
    if (pids.length) q(db.from("photos").select("*").in("id", pids)).then((ph) => {
      box.querySelectorAll("[data-photo]").forEach((el) => { const p = ph.find((x) => x.id === el.dataset.photo); el.dataset.path = p ? p.thumbnail_path || p.storage_path : ""; });
      hydrateMedia(box);
    });
  }
  async function addAiQuestion(runId, i, btn) {
    const run = $("ai-result")?._run; const x = run?.id === runId ? run.result.questions[i] : null; if (!x) return;
    btn.disabled = true;
    const row = await q(db.from("questions").insert({
      book_id: S.book.id, chapter_id: x.chapter_id || null, person_id: run.person_id || null, text: x.text, source: "ai",
      photo_id: x.photo_id || null, from_story_id: x.story_ids?.[0] || null, sort_order: 200 + S.questions.length,
    }).select().single(), "질문을 넣지 못했습니다");
    S.questions.push(row);
    btn.outerHTML = `<span class="font-bold text-[#1E6B43]">✓ 질문 목록에 넣었습니다</span>`;
  }

  // ---------------------------------------------------------------- ⚙️ 설정
  async function renderSettings() {
    const b = S.book, ed = canEdit() ? "" : "disabled", owner = b.my_role === "owner";
    const members = await q(db.from("book_members").select("*").eq("book_id", b.id));
    const names = await nameMap(members.map((m) => m.profile_id));
    const stories = await bookStories();
    const perCh = (cid) => stories.filter((s) => storyChapter(s) === cid).length;
    $("view").innerHTML = `
      <section class="card p-6 space-y-3">
        <h3 class="text-xl font-bold text-[#4A3525]">📘 책 정보</h3>
        <div class="grid sm:grid-cols-2 gap-3">
          <div><label class="font-bold">제목</label><input id="bk-title" ${ed} class="field" value="${esc(b.title)}"></div>
          <div><label class="font-bold">부제</label><input id="bk-sub" ${ed} class="field" value="${esc(b.subtitle)}"></div>
          <div><label class="font-bold">종류</label><select id="bk-purpose" ${ed} class="field">${Object.entries(LABEL.purpose).map(([k, v]) => `<option value="${k}" ${k === b.purpose ? "selected" : ""}>${v}</option>`).join("")}</select></div>
          <div><label class="font-bold">진행 상태</label><select id="bk-status" ${ed} class="field">${Object.entries(LABEL.bookStatus).filter(([k]) => k !== "published").map(([k, v]) => `<option value="${k}" ${k === b.status ? "selected" : ""}>${v}</option>`).join("")}</select></div>
          <div><label class="font-bold">목표일 (선택)</label><input id="bk-date" type="date" ${ed} class="field" value="${esc(b.target_date)}"></div>
          <div><label class="font-bold">목표일 이유</label><input id="bk-reason" ${ed} class="field" value="${esc(b.target_reason)}" placeholder="예: 팔순 잔치"></div>
        </div>
        ${canEdit() ? `<button class="btn btn-brown" onclick="App.saveBook()">책 정보 저장</button>` : ""}
      </section>

      <section class="card p-6 space-y-3">
        <h3 class="text-xl font-bold text-[#4A3525]">📑 장 구성</h3>
        ${S.chapters.map((c, i) => `<div class="flex flex-wrap items-center gap-2 bg-[#FAF6F0] p-3 rounded-xl">
          <span class="font-bold w-14">제${i + 1}장</span>
          <input ${ed} class="field flex-1 min-w-[10rem] !py-2" value="${esc(c.title)}" data-ch-title="${c.id}" onchange="App.saveChapters(true)">
          <label class="text-sm">최소 이야기 <input ${ed} type="number" min="1" class="field !w-20 !py-2" value="${c.min_stories}" data-ch-min="${c.id}" onchange="App.saveChapters(true)"></label>
          <span class="text-sm font-bold ${perCh(c.id) >= c.min_stories ? "text-[#1E6B43]" : "text-[#B45309]"}">${perCh(c.id)}개 모임</span>
          ${canEdit() ? `<button class="btn btn-soft !py-1" onclick="App.moveChapter('${c.id}',-1)">▲</button><button class="btn btn-soft !py-1" onclick="App.moveChapter('${c.id}',1)">▼</button><button class="btn !py-1 bg-red-50 text-red-700 border border-red-200" onclick="App.deleteChapter('${c.id}')">지우기</button>` : ""}
        </div>`).join("")}
        ${canEdit() ? `<div class="flex gap-2 flex-wrap"><input id="new-ch" class="field flex-1" placeholder="새 장 제목"><button class="btn btn-amber" onclick="App.addChapter()">＋ 장 추가</button><button class="btn btn-brown" onclick="App.saveChapters()">장 저장</button></div>` : ""}
      </section>

      <section class="card p-6 space-y-3">
        <h3 class="text-xl font-bold text-[#4A3525]">👴 이 책의 어르신</h3>
        ${S.people.map((p) => `<div class="bg-[#FAF6F0] p-3 rounded-xl space-y-2">
          <div class="text-lg"><b>${esc(p.name)}</b> · ${esc(LABEL.personRole[p.role])} · 이 책에서 호칭 "${esc(honor(p))}"${p.birth_year ? ` · ${p.birth_year}년생` : ""}${p.hometown ? ` · 고향 ${esc(p.hometown)}` : ""}</div>
          <div class="text-sm font-bold ${p.profile_id ? "text-[#1E6B43]" : p.login_email ? "text-[#B45309]" : "text-[#6B5B4E]"}">어르신 로그인: ${p.profile_id ? "연결됨 ✓" : p.login_email ? "첫 로그인 기다리는 중" : "없음 (가족 화면으로만 진행)"}${p.login_email ? ` · ${esc(p.login_email)}` : ""}</div>
          ${canEdit() ? `<div class="flex flex-wrap gap-2">
            <input class="field flex-1 min-w-[12rem] !py-2" type="email" data-elder-email="${p.id}" value="${esc(p.login_email)}" placeholder="어르신 로그인 이메일 (선택)">
            <button class="btn btn-brown text-sm" onclick="App.setElderLogin('${p.id}')">로그인 이메일 저장</button>
            <button class="btn btn-amber text-sm" onclick="App.startElderPreview('${p.id}')">👀 어르신 화면 미리보기</button></div>` : ""}
        </div>`).join("")}
        ${canEdit() ? `<p class="text-sm text-[#6B5B4E]">어르신 이메일을 저장해 두면, 어르신이 그 이메일로 처음 로그인하실 때 자동으로 연결되어 큰 글씨 어르신 화면(구술·사진만)이 열립니다. 어르신 휴대폰에서 가족이 한 번 대신 로그인해 드리면 그 뒤로는 로그인 상태가 유지됩니다.</p>` : ""}
        ${canEdit() ? `<details><summary class="cursor-pointer font-bold text-[#92400E]">＋ 어르신 더 등록하기 (부부 이야기 등)</summary>
          <div class="grid sm:grid-cols-2 gap-3 mt-3">
            <input id="np-name" class="field" placeholder="성함"><input id="np-honor" class="field" placeholder="호칭 (예: 어머님)">
            <input id="np-birth" type="number" class="field" placeholder="태어난 해 (선택)"><input id="np-home" class="field" placeholder="고향 (선택)">
            <select id="np-role" class="field">${Object.entries(LABEL.personRole).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
            <button class="btn btn-main" onclick="App.addPerson()">등록</button>
          </div></details>` : ""}
      </section>

      <section class="card p-6 space-y-3">
        <h3 class="text-xl font-bold text-[#4A3525]">👨‍👩‍👧 함께 만드는 가족</h3>
        ${members.map((m) => `<div class="bg-[#FAF6F0] p-3 rounded-xl">${esc(names[m.profile_id] || "(이름 없음)")} · ${esc(LABEL.role[m.role])}${m.relation ? ` · ${esc(m.relation)}` : ""}${m.profile_id === S.user.id ? " (나)" : ""}</div>`).join("")}
        ${owner ? `<div class="grid sm:grid-cols-4 gap-2">
          <input id="inv-email" class="field sm:col-span-2" placeholder="가족 이메일"><input id="inv-rel" class="field" placeholder="관계 (예: 손녀)">
          <select id="inv-role" class="field"><option value="editor">편집</option><option value="viewer">보기</option></select>
          <button class="btn btn-main sm:col-span-4" onclick="App.invite()">가족 초대</button></div>
          <p class="text-sm text-[#6B5B4E]">초대받을 가족이 먼저 이 주소에서 한 번 로그인해 있어야 합니다.</p>` : ""}
      </section>

      ${canEdit() ? `<section class="card p-6 space-y-3">
        <h3 class="text-xl font-bold text-[#4A3525]">📥 예전 구술 웹 기록 가져오기</h3>
        <p class="text-[#6B5B4E]">예전 구술 화면에서 [파일(.txt)로 저장하기]로 받은 파일을 고르면, 장·질문·말씀을 이 책으로 옮깁니다. 말씀은 지금 선택된 어르신(${esc(curPerson()?.name || "")}) 것으로 들어갑니다.</p>
        <input type="file" accept=".txt,text/plain" class="field" onchange="App.importOld(this.files[0])">
      </section>` : ""}
      <details class="card p-6"><summary class="cursor-pointer text-xl font-bold text-[#4A3525]">📲 앱으로 설치하기 ${isStandalone() ? `<span class="text-base text-[#1E6B43]">· 지금 앱으로 쓰는 중</span>` : ""}</summary>
        <div class="mt-3 space-y-3 text-lg">${installGuide()}</div></details>`;
  }
  async function saveBook() {
    const patch = { title: $("bk-title").value.trim() || S.book.title, subtitle: $("bk-sub").value.trim() || null, purpose: $("bk-purpose").value, status: $("bk-status").value, target_date: $("bk-date").value || null, target_reason: $("bk-reason").value.trim() || null };
    await q(db.from("books").update(patch).eq("id", S.book.id), "저장 실패");
    Object.assign(S.book, patch); $("hdr-title").textContent = S.book.title; toast("책 정보를 저장했습니다.");
  }
  async function saveChapters(silent) {
    for (const c of S.chapters) {
      const title = document.querySelector(`[data-ch-title="${c.id}"]`)?.value.trim() || c.title;
      const min = parseInt(document.querySelector(`[data-ch-min="${c.id}"]`)?.value) || c.min_stories;
      if (title !== c.title || min !== c.min_stories) await q(db.from("chapters").update({ title, min_stories: min }).eq("id", c.id));
    }
    await loadBookData(); if (!silent) { toast("장 구성을 저장했습니다."); renderSettings(); }
  }
  async function addChapter() {
    const title = $("new-ch").value.trim(); if (!title) return toast("장 제목을 넣어 주세요.");
    await saveChapters(true);
    await q(db.from("chapters").insert({ book_id: S.book.id, title, sort_order: S.chapters.length + 1 }));
    await loadBookData(); renderSettings();
  }
  async function moveChapter(id, dir) {
    await saveChapters(true);
    const i = S.chapters.findIndex((c) => c.id === id), j = i + dir;
    if (j < 0 || j >= S.chapters.length) return;
    const arr = [...S.chapters]; [arr[i], arr[j]] = [arr[j], arr[i]];
    for (let k = 0; k < arr.length; k++) if (arr[k].sort_order !== k + 1) await q(db.from("chapters").update({ sort_order: k + 1 }).eq("id", arr[k].id));
    await loadBookData(); renderSettings();
  }
  async function addPerson() {
    const name = $("np-name").value.trim(); if (!name) return toast("성함을 넣어 주세요.");
    const p = await q(db.from("people").insert({ name, default_honorific: $("np-honor").value.trim(), birth_year: parseInt($("np-birth").value) || null, hometown: $("np-home").value.trim() || null, created_by: S.user.id }).select().single());
    await q(db.from("book_people").insert({ book_id: S.book.id, person_id: p.id, role: $("np-role").value }));
    await loadBookData(); renderSettings(); toast(`${name} 님을 등록했습니다.`);
  }
  async function setElderLogin(personId) {
    const email = document.querySelector(`[data-elder-email="${personId}"]`).value.trim();
    const r = await q(db.rpc("set_elder_login", { person: personId, elder_email: email }), "저장 실패");
    toast(r === "linked" ? "어르신 계정과 연결했습니다." : r === "waiting" ? "저장했습니다. 어르신이 이 이메일로 처음 로그인하시면 연결됩니다." : "어르신 로그인을 지웠습니다.");
    await loadBookData(); renderSettings();
  }
  function startElderPreview(personId) { autoSave(); S.elderPreview = true; S.personId = personId; S.qIndex = 0; setTab("interview"); }
  function endElderPreview() { S.elderPreview = null; $("elder-banner")?.remove(); setTab("settings"); }
  async function invite() {
    const email = $("inv-email").value.trim(); if (!email) return toast("이메일을 넣어 주세요.");
    await q(db.rpc("add_book_member", { b: S.book.id, member_email: email, member_role: $("inv-role").value, member_relation: $("inv-rel").value.trim() || null }), "초대 실패");
    toast("가족을 초대했습니다."); renderSettings();
  }

  // 예전 구술 웹(.txt) 형식:  ----- / [장 제목] (날짜) / 질문 n: ... / (빈 줄) / 아버님 말씀: / 본문
  function parseOldTxt(t) {
    const blocks = t.split(/^-{10,}\s*$/m).slice(1), out = [];
    for (const blk of blocks) {
      const m = blk.match(/^\s*\[(.+?)\]\s*\((.*?)\)\s*\n질문\s*\d+:\s*([\s\S]*?)\n\s*\n[^\n]*말씀:\s*\n([\s\S]*)$/);
      if (m) out.push({ chapter: m[1].replace(/^제\s*\d+\s*장\.\s*/, "").replace(/\s*\(이어쓰기\)\s*$/, "").trim(), date: m[2].trim(), question: m[3].trim(), answer: m[4].trim() });
    }
    return out;
  }
  async function importOld(file) {
    if (!file) return;
    const items = parseOldTxt(await file.text());
    if (!items.length) return toast("예전 구술 웹 형식의 기록을 찾지 못했습니다.");
    if (!(await ask(`기록 ${items.length}개를 이 책으로 가져올까요?`))) return;
    await saveChapters(true);
    for (const it of items) {
      let ch = S.chapters.find((c) => c.title === it.chapter);
      if (!ch) { ch = await q(db.from("chapters").insert({ book_id: S.book.id, title: it.chapter, sort_order: S.chapters.length + 1 }).select().single()); S.chapters.push(ch); }
      let qq = S.questions.find((x) => x.text === it.question);
      if (!qq) { qq = await q(db.from("questions").insert({ book_id: S.book.id, chapter_id: ch.id, text: it.question, source: "family", status: "answered", sort_order: 100 + S.questions.length }).select().single()); S.questions.push(qq); }
      else if (qq.status !== "answered") await q(db.from("questions").update({ status: "answered" }).eq("id", qq.id));
      const d = it.date.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
      const told = d ? new Date(+d[1], +d[2] - 1, +d[3], 12).toISOString() : new Date().toISOString();
      await q(db.from("stories").insert({ person_id: S.personId, question_id: qq.id, transcript: it.answer, told_at: told, recorded_by: S.user.id }));
    }
    await loadBookData(); toast(`기록 ${items.length}개를 가져왔습니다.`); setTab("archive");
  }

  // ---------------------------------------------------------------- 글자 크기
  function setFont(v) {
    if (!["s", "m", "l", "xl"].includes(v)) v = "m";
    document.documentElement.dataset.font = v;
    try { localStorage.setItem("storybook_font", v); } catch {}
    const sel = $("font-select"); if (sel) sel.value = v;
  }
  function savedFont() { try { return localStorage.getItem("storybook_font"); } catch { return null; } }


  window.App = {
    openEditStory, saveStoryEdit: once("saveStoryEdit", saveStoryEdit), revertStoryEdit: once("revertStoryEdit", revertStoryEdit), hideStory: once("hideStory", hideStory), restoreStory: once("restoreStory", restoreStory),
    moveStory: once("moveStory", moveStory), moveQuestion: once("moveQuestion", moveQuestion), deleteChapter: once("deleteChapter", deleteChapter),
    goHome, openBook, createBook: once("createBook", createBook), setTab, pickPerson, pickPersonSilently, setFont, logout, sendLogin, closeModal,
    installApp, verifyCode: once("verifyCode", verifyCode),
    mic: (t, b) => Rec.toggle(t, b), speakQ, draftInput, togglePrev, archSec, archCard, archAll, nextQ: once("nextQ", nextQ), saveAnswer: once("nextQ", nextQ), skipQ: once("skipQ", skipQ), prevQ, jumpToChapter, openAddQuestion, addQuestion: once("addQuestion", addQuestion), deleteQuestion, jumpToQ,
    uploadPhotos: once("uploadPhotos", uploadPhotos), openPhoto, savePhotoComment: once("savePhotoComment", savePhotoComment), savePhotoInfo: once("savePhotoInfo", savePhotoInfo), deletePhoto, followUp, copyAll, downloadTxt,
    saveBook, saveChapters, setElderLogin, startElderPreview, endElderPreview, addChapter: once("addChapter", addChapter), moveChapter, addPerson: once("addPerson", addPerson), invite: once("invite", invite), importOld: once("importOld", importOld), _parseOldTxt: parseOldTxt,
    openAi, _showRun: showRun, saveBlueprint: once("saveBlueprint", saveBlueprint), startAi: once("startAi", startAi), addAiQuestion,
  };
  $("modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
  start().catch((e) => { console.error(e); toast("시작하지 못했습니다: " + e.message); });
})();
