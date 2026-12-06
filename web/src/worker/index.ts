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
const AI_TIMEOUT_MS = 20_000;

async function suggest(env: Env, query: string, lang: Lang): Promise<Suggestion[]> {
  const models = [env.MODEL, env.FALLBACK_MODEL].filter((m): m is string => !!m);
  let lastErr: unknown = null;
  for (const model of models) {
    const t0 = Date.now();
    try {
      const out = await withTimeout(
        env.AI.run(model as any, {
          messages: buildMessages(query, lang),
          max_tokens: 900,
          temperature: 0.6,
        } as any),
        AI_TIMEOUT_MS,
        model,
      );
      const list = parseSuggestions(extractText(out));
      console.log("ai_ok", model, `${Date.now() - t0}ms`, `${list.length} games`);
      if (list.length > 0) return list;
      console.warn("ai_unparseable", model, extractText(out).slice(0, 300));
    } catch (err) {
      lastErr = err;
      console.error("ai_error", model, `${Date.now() - t0}ms`, String(err));
    }
  }
  if (lastErr) throw lastErr;
  return [];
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
  const res = json({ query, results }, 200, {
    "cache-control": `public, max-age=${CACHE_TTL}`,
  });
  if (deps.cache && results.length > 0 && results.every((r) => r.appId !== null)) ctx.waitUntil(deps.cache.put(key, res.clone()));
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
