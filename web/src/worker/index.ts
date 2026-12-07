import {
  buildMessages,
  extractText,
  lookupSteam,
  normalizeQuery,
  parseSuggestions,
  withTimeout,
  type Lang,
  type Suggestion,
} from "./recommend";

export interface Env {
  AI: Ai;
  MODEL: string;
  FALLBACK_MODEL?: string;
  RL_IP: RateLimit;
  RL_GLOBAL: RateLimit;
  ASSETS: Fetcher;
}

const CACHE_TTL = 60 * 60 * 24;

// The Cache API is a no-op on *.workers.dev, so also keep recent answers in
// memory: repeated questions (like the example chips) return instantly.
const memo = new Map<string, { at: number; body: string }>();
const MEMO_MAX = 200;
export function memoGet(key: string): string | null {
  const hit = memo.get(key);
  if (!hit || Date.now() - hit.at > CACHE_TTL * 1000) return null;
  return hit.body;
}
export function memoClear() {
  memo.clear();
}
export function memoSet(key: string, body: string) {
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value as string);
  memo.set(key, { at: Date.now(), body });
}
// Total time budget for the AI step. The fast fallback model is started as a
// hedge if the primary hasn't answered after HEDGE_AFTER_MS; the first usable
// answer wins. Keeps the whole request well under the browser's timeout.
export const AI_DEADLINE_MS = 22_000;
export const HEDGE_AFTER_MS = 7_000;

async function callModel(env: Env, model: string, query: string, lang: Lang): Promise<Suggestion[]> {
  const t0 = Date.now();
  try {
    const out = await env.AI.run(model as any, {
      messages: buildMessages(query, lang),
      max_tokens: 600,
      temperature: 0.6,
    } as any);
    const list = parseSuggestions(extractText(out));
    console.log("ai_ok", model, `${Date.now() - t0}ms`, `${list.length} games`);
    if (list.length === 0) {
      console.warn("ai_unparseable", model, extractText(out).slice(0, 300));
      throw new Error("unparseable");
    }
    return list;
  } catch (err) {
    console.error("ai_error", model, `${Date.now() - t0}ms`, String(err));
    throw err;
  }
}

export async function suggest(
  env: Env,
  query: string,
  lang: Lang,
  opts = { deadline: AI_DEADLINE_MS, hedgeAfter: HEDGE_AFTER_MS },
): Promise<Suggestion[]> {
  const primary = callModel(env, env.MODEL, query, lang);
  const fallbackModel = env.FALLBACK_MODEL;
  if (!fallbackModel) return withTimeout(primary, opts.deadline, env.MODEL);

  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const startFallback = () => {
    if (started) return null;
    started = true;
    if (timer) clearTimeout(timer);
    return callModel(env, fallbackModel, query, lang);
  };
  // Start the fallback early if the primary is slow, or at once if it fails.
  const hedged = new Promise<Suggestion[]>((resolve, reject) => {
    timer = setTimeout(() => {
      console.log("ai_hedge", fallbackModel);
      startFallback()?.then(resolve, reject);
    }, opts.hedgeAfter);
    primary.catch(() => {
      const p = startFallback();
      if (p) p.then(resolve, reject);
    });
  });
  try {
    return await withTimeout(firstSuccess([primary, hedged]), opts.deadline, "ai");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Resolves with the first promise that succeeds; rejects only if all fail.
function firstSuccess<T>(ps: Promise<T>[]): Promise<T> {
  return new Promise((resolve, reject) => {
    let failed = 0;
    let lastErr: unknown;
    for (const p of ps)
      p.then(resolve, (e) => {
        lastErr = e;
        if (++failed === ps.length) reject(lastErr);
      });
  });
}

function json(body: unknown, status = 200, extra: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extra },
  });
}

async function sha(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function handleRecommend(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  deps: { fetch: typeof fetch; cache: Cache | null } = {
    fetch: (u, i) => fetch(u, { ...i, cf: { cacheTtl: 3600, cacheEverything: true } } as RequestInit),
    cache: typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null,
  },
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  const query = normalizeQuery(body?.query);
  if (!query) return json({ error: "invalid_query" }, 400);
  const lang: Lang = body?.lang === "zh" ? "zh" : "en";

  // Identical questions are served from cache and do not count against limits.
  const key = new Request(
    `https://cache.smart-game-search/recommend/${lang}/${await sha(query.toLowerCase())}`,
  );
  const mem = memoGet(key.url);
  if (mem) return json(JSON.parse(mem), 200, { "x-cache": "memory" });
  const hit = deps.cache ? await deps.cache.match(key) : undefined;
  if (hit) return hit;

  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const [perIp, global] = await Promise.all([
    env.RL_IP.limit({ key: ip }),
    env.RL_GLOBAL.limit({ key: "global" }),
  ]);
  if (!perIp.success || !global.success) {
    return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
  }

  let suggestions: Suggestion[];
  try {
    suggestions = await suggest(env, query, lang);
  } catch {
    // Daily free allocation used up, model unavailable, or too slow.
    return json({ error: "ai_unavailable" }, 503);
  }
  if (suggestions.length === 0) return json({ error: "no_suggestions" }, 502);

  const t0 = Date.now();
  const results = await lookupSteam(suggestions, deps.fetch);
  console.log("steam_done", `${Date.now() - t0}ms`, `${results.length} cards`);
  const complete = results.length > 0 && results.every((r) => r.appId !== null);
  if (complete) memoSet(key.url, JSON.stringify({ query, results }));
  const res = json({ query, results }, 200, {
    "cache-control": `public, max-age=${CACHE_TTL}`,
  });
  if (deps.cache && complete) ctx.waitUntil(deps.cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/recommend") return handleRecommend(request, env, ctx);
    if (url.pathname.startsWith("/api/")) return json({ error: "not_found" }, 404);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
