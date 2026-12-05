import {
  buildMessages,
  extractText,
  lookupSteam,
  normalizeQuery,
  parseSuggestions,
  type Lang,
} from "./recommend";

export interface Env {
  AI: Ai;
  MODEL: string;
  RL_IP: RateLimit;
  RL_GLOBAL: RateLimit;
  ASSETS: Fetcher;
}

const CACHE_TTL = 60 * 60 * 24;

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

  let suggestions;
  try {
    const out = await env.AI.run(env.MODEL as any, {
      messages: buildMessages(query, lang),
      max_tokens: 2048,
      temperature: 0.7,
    } as any);
    suggestions = parseSuggestions(extractText(out));
  } catch (err) {
    console.error("ai_error", String(err));
    // Daily free allocation used up, or model unavailable.
    return json({ error: "ai_unavailable" }, 503);
  }
  if (suggestions.length === 0) return json({ error: "no_suggestions" }, 502);

  const results = await lookupSteam(suggestions, deps.fetch);
  const res = json({ query, results }, 200, {
    "cache-control": `public, max-age=${CACHE_TTL}`,
  });
  if (deps.cache && results.length > 0) ctx.waitUntil(deps.cache.put(key, res.clone()));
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
