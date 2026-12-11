// Upstash Redis(REST)를 쓰고, 연결 정보가 없으면 메모리에 임시로 둔다(로컬 테스트용).
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
export const hasRedis = !!(URL_ && TOKEN);

// --- 메모리 대체 (Vercel에서는 인스턴스마다 따로라서 통계용으로는 쓰지 않음) ---
const mem = { kv: new Map(), sets: new Map(), z: new Map() };
function memCmd([c, k, ...a]) {
  switch (c.toUpperCase()) {
    case "INCR": { const v = (mem.kv.get(k) || 0) + 1; mem.kv.set(k, v); return v; }
    case "EXPIRE": return 1;
    case "SADD": { const s = mem.sets.get(k) || new Set(); mem.sets.set(k, s); const had = s.has(a[0]); s.add(a[0]); return had ? 0 : 1; }
    case "ZINCRBY": { const z = mem.z.get(k) || new Map(); mem.z.set(k, z); const v = (z.get(a[1]) || 0) + Number(a[0]); z.set(a[1], v); return String(v); }
    case "ZREVRANGE": {
      const z = mem.z.get(k) || new Map();
      const arr = [...z.entries()].sort((x, y) => y[1] - x[1]).slice(Number(a[0]), Number(a[1]) + 1);
      return arr.flatMap(([m, s]) => [m, String(s)]);
    }
    default: return null;
  }
}

// 여러 명령을 한 번에 보낸다. 결과는 명령 순서대로 배열.
export async function pipe(cmds) {
  if (!cmds.length) return [];
  if (!hasRedis) return cmds.map(memCmd);
  const r = await fetch(URL_.replace(/\/$/, "") + "/pipeline", {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmds.map((c) => c.map(String))),
  });
  if (!r.ok) throw new Error("redis " + r.status);
  const out = await r.json();
  return out.map((x) => (x && "result" in x ? x.result : null));
}
