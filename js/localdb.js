// 체험 모드용: supabase-js 의 일부 문법을 흉내 내어 브라우저(localStorage + IndexedDB)에 저장합니다.
// 앱 코드는 Supabase 와 똑같이 db.from('stories').select()... 로 씁니다. 권한 규칙(RLS)은 없습니다.
(function () {
  const PREFIX = "storybook_demo_v1:";
  const DEMO_USER = { id: "00000000-0000-4000-8000-000000000001", email: "demo@local" };

  const DEFAULTS = {
    profiles: () => ({ display_name: "나(체험)", email: DEMO_USER.email, phone: null }),
    people: () => ({ default_honorific: "", birth_year: null, hometown: null, deceased_on: null, profile_id: null, login_email: null, created_by: DEMO_USER.id }),
    books: () => ({ subtitle: null, purpose: "autobiography", status: "collecting", target_date: null, target_reason: null, template_id: "basic", drive_folder_id: null, owner_id: DEMO_USER.id }),
    book_members: () => ({ role: "editor", relation: null }),
    book_people: () => ({ role: "main", honorific: null }),
    blueprints: () => ({ is_current: true, intake: {}, interview_rules: "", writing_style: "", avoid_topics: null, created_by: "family" }),
    chapters: () => ({ sort_order: 0, summary: null, status: "collecting", min_stories: 5, locked_at: null }),
    photos: () => ({ drive_file_id: null, storage_path: null, original_name: "", thumbnail_path: null, width: null, height: null, period_text: null, place_text: null, others_text: null, link_status: "ok", last_checked_at: null, uploaded_by: DEMO_USER.id }),
    photo_people: () => ({ position_note: null }),
    questions: () => ({ chapter_id: null, person_id: null, source: "family", from_story_id: null, photo_id: null, status: "pending", sort_order: 0 }),
    stories: () => ({ question_id: null, photo_id: null, audio_file_id: null, audio_seconds: null, period_text: null, place_text: null, told_at: new Date().toISOString(), recorded_by: DEMO_USER.id }),
    book_items: () => ({ sort_order: 0, story_id: null, photo_id: null, edited_text: "", layout_hint: "inline", qr_audio: false }),
    revisions: () => ({ before_text: "", after_text: "", reason: null, changed_by: DEMO_USER.id }),
    approvals: () => ({ book_item_id: null, note: null, audio_file_id: null, recorded_by: DEMO_USER.id }),
    editions: () => ({ published_by: DEMO_USER.id, published_at: new Date().toISOString() }),
  };
  const COMPOSITE_KEYS = { story_edits: ["book_id", "story_id"], story_chapters: ["book_id", "story_id"], book_members: ["book_id", "profile_id"], book_people: ["book_id", "person_id"], photo_people: ["photo_id", "person_id"] };

  const load = (t) => { try { return JSON.parse(localStorage.getItem(PREFIX + t) || "[]"); } catch { return []; } };
  const save = (t, rows) => localStorage.setItem(PREFIX + t, JSON.stringify(rows));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => ((Math.random() * 16) | 0).toString(16)));

  class Query {
    constructor(table) { this.table = table; this.filters = []; this.op = "select"; this.orders = []; this.mode = null; this.returning = false; }
    select() { if (this.op !== "select") this.returning = true; return this; }
    insert(v) { this.op = "insert"; this.values = Array.isArray(v) ? v : [v]; return this; }
    update(v) { this.op = "update"; this.values = v; return this; }
    delete() { this.op = "delete"; return this; }
    eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
    neq(c, v) { this.filters.push((r) => r[c] !== v); return this; }
    in(c, arr) { this.filters.push((r) => arr.includes(r[c])); return this; }
    is(c, v) { this.filters.push((r) => (r[c] ?? null) === v); return this; }
    order(c, o = {}) { this.orders.push([c, o.ascending !== false]); return this; }
    limit(n) { this.lim = n; return this; }
    single() { this.mode = "single"; return this; }
    maybeSingle() { this.mode = "maybe"; return this; }
    then(res, rej) { return Promise.resolve().then(() => this.run()).then(res, rej); }
    match(r) { return this.filters.every((f) => f(r)); }
    run() {
      let rows = load(this.table), out;
      const now = new Date().toISOString();
      if (this.op === "insert") {
        const keys = COMPOSITE_KEYS[this.table];
        out = this.values.map((v) => ({ ...(keys ? {} : { id: uuid() }), ...(DEFAULTS[this.table] ? DEFAULTS[this.table]() : {}), created_at: now, ...v }));
        for (const r of out) {
          if (keys && rows.some((x) => keys.every((k) => x[k] === r[k]))) return { data: null, error: { message: "이미 등록되어 있습니다." } };
        }
        if (this.table === "blueprints") { // 트리거 흉내: 새 판만 현재 판
          rows = rows.map((x) => (out.some((r) => r.book_id === x.book_id) ? { ...x, is_current: false } : x));
        }
        rows = rows.concat(out); save(this.table, rows);
        if (this.table === "books") { // 트리거 흉내: 만든 사람 = 주인
          const m = load("book_members"); out.forEach((b) => m.push({ book_id: b.id, profile_id: b.owner_id, role: "owner", relation: null, created_at: now })); save("book_members", m);
        }
      } else if (this.op === "update") {
        if (this.table === "stories") return { data: null, error: { message: "구술 원본은 수정할 수 없습니다." } };
        out = [];
        rows = rows.map((r) => (this.match(r) ? (out.push({ ...r, ...this.values }), { ...r, ...this.values }) : r));
        save(this.table, rows);
      } else if (this.op === "delete") {
        if (this.table === "stories") return { data: null, error: { message: "구술 원본은 삭제할 수 없습니다." } };
        out = rows.filter((r) => this.match(r));
        save(this.table, rows.filter((r) => !this.match(r)));
      } else {
        out = rows.filter((r) => this.match(r));
        for (const [c, asc] of [...this.orders].reverse()) out.sort((a, b) => ((a[c] ?? "") > (b[c] ?? "") ? 1 : (a[c] ?? "") < (b[c] ?? "") ? -1 : 0) * (asc ? 1 : -1));
        if (this.lim != null) out = out.slice(0, this.lim);
      }
      if (this.op !== "select" && !this.returning) return { data: null, error: null };
      if (this.mode === "single") return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: "행을 찾지 못했습니다." } };
      if (this.mode === "maybe") return { data: out[0] || null, error: null };
      return { data: out, error: null };
    }
  }

  // 파일은 IndexedDB 에 Blob 으로
  const idb = () => new Promise((res, rej) => { const r = indexedDB.open("storybook_demo_files", 1); r.onupgradeneeded = () => r.result.createObjectStore("files"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const urlCache = {};
  const storage = {
    from(bucket) {
      return {
        async upload(path, blob) {
          const d = await idb();
          await new Promise((res, rej) => { const tx = d.transaction("files", "readwrite"); tx.objectStore("files").put(blob, bucket + "/" + path); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
          return { data: { path }, error: null };
        },
        async createSignedUrl(path) {
          const key = bucket + "/" + path;
          if (urlCache[key]) return { data: { signedUrl: urlCache[key] }, error: null };
          const d = await idb();
          const blob = await new Promise((res) => { const g = d.transaction("files").objectStore("files").get(key); g.onsuccess = () => res(g.result); g.onerror = () => res(null); });
          if (!blob) return { data: null, error: { message: "파일 없음" } };
          urlCache[key] = URL.createObjectURL(blob);
          return { data: { signedUrl: urlCache[key] }, error: null };
        },
      };
    },
  };

  if (!load("profiles").length) save("profiles", [{ id: DEMO_USER.id, ...DEFAULTS.profiles(), created_at: new Date().toISOString() }]);

  window.createLocalDb = () => ({
    isDemo: true,
    from: (t) => new Query(t === "member_names" ? "profiles" : t),
    storage,
    async rpc(name, args = {}) {
      if (name === "elder_mark_question") { await new Query("questions").update({ status: args.new_status }).eq("id", args.qid); return { data: null, error: null }; }
      if (name === "set_elder_login") { const e = (args.elder_email || "").trim().toLowerCase() || null; await new Query("people").update({ login_email: e }).eq("id", args.person); return { data: e ? "waiting" : "cleared", error: null }; }
      return { data: null, error: { message: "체험 모드에서는 가족 초대를 할 수 없습니다. Supabase 를 연결해 주세요." } };
    },
    auth: {
      async getSession() { return { data: { session: { user: DEMO_USER } } }; },
      onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
      async signInWithOtp() { return { error: null }; },
      async signOut() { return { error: null }; },
    },
  });
})();
