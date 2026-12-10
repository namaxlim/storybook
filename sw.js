// 이야기책 서비스 워커: 인터넷 없이도 앱을 열 수 있게 화면 파일과 마지막으로 본 자료를 기기에 보관.
// 새 버전: 화면 파일은 "인터넷 먼저, 안 되면 보관본"이라 연결되어 있으면 항상 최신이 열림.
const VERSION = "v19";
const SHELL = "storybook-shell-" + VERSION;
const RUNTIME = "storybook-runtime";   // 외부 라이브러리·글꼴
const API = "storybook-api";           // 마지막으로 불러온 책 자료 (오프라인에서 보여 주기용)
const SHELL_FILES = ["./", "index.html", "css/tailwind.css", "js/config.js", "js/localdb.js", "js/app.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png", "icons/favicon-64.png"];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    await (await caches.open(SHELL)).addAll(SHELL_FILES);
    // 로그인·DB 라이브러리도 처음부터 보관 (첫 방문 직후 오프라인이 되어도 열리게)
    const rt = await caches.open(RUNTIME);
    for (const u of ["https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"]) await rt.add(new Request(u, { mode: "no-cors" })).catch(() => {});
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("storybook-shell-") && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener("message", (e) => { if (e.data === "clear-api") caches.delete(API); });

function timeout(ms) { return new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms)); }

async function networkFirst(req, cacheName, { ignoreSearch = false, wait = 0 } = {}) {
  const cache = await caches.open(cacheName);
  try {
    const res = await (wait ? Promise.race([fetch(req), timeout(wait)]) : fetch(req));
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch }) || (ignoreSearch && await caches.match(req, { ignoreSearch: true }));
    if (hit) return hit;
    if (req.mode === "navigate") { const idx = await caches.match("index.html"); if (idx) return idx; }
    throw err;
  }
}
async function staleWhileRevalidate(req) {
  const cache = await caches.open(RUNTIME);
  const hit = await cache.match(req);
  const net = fetch(req).then((res) => { if (res && (res.ok || res.type === "opaque")) cache.put(req, res.clone()); return res; }).catch(() => hit);
  return hit || net;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return; // 저장·로그인 등은 그대로 서버로
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (url.pathname.endsWith("/sw.js")) return;
    e.respondWith(networkFirst(req, SHELL, { ignoreSearch: true, wait: 6000 }));
    return;
  }
  // Supabase 자료 읽기(rest)만 보관. 로그인(auth)·사진 파일 서명 주소는 보관하지 않음
  if (url.hostname.endsWith(".supabase.co")) {
    if (url.pathname.startsWith("/rest/v1/")) e.respondWith(networkFirst(req, API, { wait: 8000 }));
    return;
  }
  if (/cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com/.test(url.hostname)) e.respondWith(staleWhileRevalidate(req));
});
