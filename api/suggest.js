// POST /api/suggest — 주제별 빈칸 추천
// 화면은 { theme, mine:[{t, th}], cid } 만 보낸다. 프롬프트와 키는 모두 여기(서버)에만 있다.
import { createHash } from "node:crypto";
import { pipe, hasRedis } from "../lib/store.js";
import { seedsFor } from "../lib/seeds.js";

const MODELS = [...new Set([process.env.ANTHROPIC_MODEL, "claude-haiku-5-5", "claude-haiku-4-5"].filter(Boolean))];
const MIN_PEOPLE = 3;          // 이만큼 서로 다른 사람이 적어야 '모두의 추천'에 보인다
const PER_MIN = 8, PER_DAY = 80; // IP별 사용량 제한
const COUNT = 6;

const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const key = (s) => s.toLowerCase().replace(/[\s.,!?~·・'"`()\[\]-]/g, "");
// 이름·연락처·주소처럼 남에게 보이면 안 될 만한 것은 통계에 넣지 않는다
const PRIVATE = /(\d[\d\s-]{6,}\d)|@|https?:|www\.|\.com|\.kr|카톡|아이디|전화|번호|주소|계좌/i;
const hash = (s) => createHash("sha256").update((process.env.HASH_SALT || "bucket100") + s).digest("hex").slice(0, 20);
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

function ipOf(req) {
  const xf = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xf || req.headers["x-real-ip"] || req.socket?.remoteAddress || "unknown";
}

async function limited(ip) {
  const h = hash("ip:" + ip), now = Date.now();
  const m = `rl:m:${h}:${Math.floor(now / 60000)}`, d = `rl:d:${h}:${new Date(now).toISOString().slice(0, 10)}`;
  try {
    const [a, , b] = await pipe([["INCR", m], ["EXPIRE", m, 120], ["INCR", d], ["EXPIRE", d, 90000]]);
    return a > PER_MIN || b > PER_DAY;
  } catch { return false; }
}

// 내 항목 제목을 이름 없이 통계에 넣는다(같은 사람이 같은 제목을 여러 번 보내도 1번만 센다)
async function contribute(mine, who) {
  const rows = mine.filter((x) => x.t.length >= 2 && !PRIVATE.test(x.t) && x.th);
  if (!rows.length || (!hasRedis && !process.env.DEV_MEM)) return;
  const adds = rows.map((x) => ["SADD", `who:${key(x.th)}:${key(x.t)}`, who]);
  const res = await pipe(adds);
  const inc = rows.filter((_, i) => res[i] === 1).map((x) => ["ZINCRBY", `pop:${key(x.th)}`, 1, x.t]);
  await pipe(inc);
}

async function popular(theme, have) {
  try {
    const [r] = await pipe([["ZREVRANGE", `pop:${key(theme)}`, 0, 39, "WITHSCORES"]]);
    const out = [];
    for (let i = 0; i < (r || []).length; i += 2) {
      const t = r[i], n = Number(r[i + 1]);
      if (n >= MIN_PEOPLE && !have.has(key(t))) out.push({ t, n });
    }
    return out;
  } catch { return []; }
}

async function askClaude(theme, mine, pop) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  const sameTheme = mine.filter((x) => x.th === theme).map((x) => x.t);
  const others = mine.filter((x) => x.th !== theme).map((x) => x.t);
  const prompt = `당신은 버킷리스트 100 앱의 추천 도우미예요. 사용자가 '${theme}' 주제의 빈칸을 채우려고 해요.

[이 주제에 이미 적은 것]
${sameTheme.join("\n") || "(없음)"}

[다른 주제에 적은 것 — 취향 참고용]
${others.slice(0, 60).join("\n") || "(없음)"}

[다른 사용자들이 이 주제에 많이 적은 것 (몇 명이 적었는지)]
${pop.slice(0, 20).map((p) => `${p.t} (${p.n}명)`).join("\n") || "(아직 없음)"}

규칙:
- 버킷리스트 ${COUNT}개를 추천하세요. 이미 적은 것과 겹치거나 거의 같은 건 빼세요.
- '다른 사용자들이 많이 적은 것' 중 이 사람 취향에 맞는 것을 최대 3개까지 그대로(글자 그대로) 고르고, 나머지는 새로 만드세요.
- 많이 적은 것 중 개인 정보(이름·연락처 등), 장난, 불쾌하거나 위험한 내용은 절대 고르지 마세요.
- 각 항목: t는 '~하기'처럼 끝나는 짧은 한국어 문장(24자 이내), sub는 구체적인 세부 목표(18자 이내, 없으면 빈 문자열).
- 사용자의 취향이 드러나면 그 결에 맞추되, 너무 뻔한 것만 고르지 말고 1~2개는 신선하게.

JSON만 출력하세요: {"items":[{"t":"...","sub":"...","pop":true 또는 false}]}`;
  try {
    let j = null;
    for (const model of MODELS) {
      const r = await fetch((process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com") + "/v1/messages", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "x-api-key": apiKey.trim(), "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model, max_tokens: 700, messages: [{ role: "user", content: prompt }] }),
      });
      if (r.ok) { j = await r.json(); break; }
      const err = (await r.text()).slice(0, 300);
      console.error("anthropic", model, r.status, err);
      if (r.status !== 404 && !(r.status === 400 && /model/i.test(err))) return null; // 모델 문제가 아니면 중단
    }
    if (!j) return null;
    const text = (j.content || []).map((c) => c.text || "").join("");
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const items = JSON.parse(m[0]).items;
    return Array.isArray(items) ? items : null;
  } catch (e) {
    console.error("anthropic fail", e?.name || e);
    return null;
  } finally { clearTimeout(timer); }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.status(200).json({ ok: true, aiKey: !!process.env.ANTHROPIC_API_KEY, stats: hasRedis });
  if (req.method !== "POST") return res.status(405).json({ error: "POST만 돼요" });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};

  const theme = clean(body.theme, 20);
  if (!theme || theme === "★") return res.status(400).json({ error: "주제를 골라 주세요" });
  const mine = (Array.isArray(body.mine) ? body.mine : []).slice(0, 100)
    .map((x) => ({ t: clean(x?.t, 40), th: clean(x?.th, 20) }))
    .filter((x) => x.t);
  const cid = clean(body.cid, 40).replace(/[^A-Za-z0-9]/g, "");

  if (await limited(ipOf(req))) return res.status(429).json({ error: "추천을 너무 많이 받았어요. 잠시 후 다시 해 주세요." });

  try { if (cid) await contribute(mine, hash("c:" + cid)); } catch (e) { console.error("contribute", e?.message); }

  const have = new Set(mine.map((x) => key(x.t)));
  const pop = await popular(theme, have);
  const popMap = new Map(pop.map((p) => [key(p.t), p.n]));

  let out = [];
  const ai = await askClaude(theme, mine, pop);
  if (ai) {
    for (const x of ai) {
      const t = clean(x?.t, 30), sub = clean(x?.sub, 24), k = key(t);
      if (!t || have.has(k) || out.some((o) => key(o.t) === k)) continue;
      const n = popMap.get(k);
      out.push(n ? { t, sub, src: "pop", n } : { t, sub, src: "ai" });
    }
  }
  // AI가 없거나 부족하면: 모두의 추천 → 기본 추천 순으로 채운다
  if (out.length < COUNT) {
    for (const p of pop.slice(0, 3)) {
      if (out.length >= COUNT) break;
      if (!PRIVATE.test(p.t) && !out.some((o) => key(o.t) === key(p.t))) out.push({ t: p.t, sub: "", src: "pop", n: p.n });
    }
    for (const t of shuffle([...seedsFor(theme)])) {
      if (out.length >= COUNT) break;
      if (!have.has(key(t)) && !out.some((o) => key(o.t) === key(t))) out.push({ t, sub: "", src: "seed" });
    }
  }
  return res.status(200).json({ items: out.slice(0, COUNT), ai: !!ai });
}
