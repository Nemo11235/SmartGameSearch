// Core logic, kept free of Worker globals so it can be unit-tested.

export const MAX_QUERY = 200;
export const MAX_RESULTS = 6;

export interface Suggestion {
  title: string;
  reason: string;
}

export interface GameCard extends Suggestion {
  appId: number | null;
  url: string;
  image: string;
  thumb: string;
  price: string | null;
}

export type Lang = "en" | "zh";

export function normalizeQuery(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const q = raw.replace(/\s+/g, " ").trim();
  if (q.length < 2 || q.length > MAX_QUERY) return null;
  return q;
}

export function buildMessages(query: string, lang: Lang) {
  const language = lang === "zh" ? "Simplified Chinese" : "English";
  return [
    {
      role: "system",
      content:
        "You are a video game recommendation engine for the Steam store. " +
        "Given what the player wants, suggest 6 real games that are sold on Steam and fit the request well. " +
        "Prefer a mix of well-known and lesser-known titles. Use each game's exact official Steam title in English. " +
        `Write each reason in ${language}, one short sentence, at most 18 words, explaining why it matches the request. ` +
        'Respond with JSON only, no prose and no code fences, in this shape: {"games":[{"title":"...","reason":"..."}]}. ' +
        "If the request is not about games, still return games loosely inspired by its theme.",
    },
    { role: "user", content: query },
  ];
}

// Pulls the text out of the different shapes Workers AI models return.
export function extractText(out: unknown): string {
  if (typeof out === "string") return out;
  const o = out as Record<string, any> | null;
  if (!o) return "";
  if (typeof o.response === "string") return o.response;
  if (o.response && typeof o.response === "object") return JSON.stringify(o.response);
  const msg = o.choices?.[0]?.message?.content ?? o.choices?.[0]?.text;
  return typeof msg === "string" ? msg : "";
}

// Tolerant JSON parse: strips reasoning blocks and code fences, then finds the object.
export function parseSuggestions(text: string): Suggestion[] {
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let data: any;
  try {
    data = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return [];
  }
  const list = Array.isArray(data) ? data : data?.games;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const g of list) {
    const title = typeof g?.title === "string" ? g.title.trim().slice(0, 120) : "";
    const reason = typeof g?.reason === "string" ? g.reason.trim().slice(0, 300) : "";
    const key = simplify(title);
    if (!title || seen.has(key)) continue;
    seen.add(key);
    out.push({ title, reason });
    if (out.length >= MAX_RESULTS + 2) break;
  }
  return out;
}

export function simplify(s: string): string {
  return s.toLowerCase().replace(/[™®©:'’\-–—.,!?]/g, "").replace(/\s+/g, " ").trim();
}

interface SteamItem {
  type?: string;
  name: string;
  id: number;
  tiny_image?: string;
  price?: { currency: string; final: number };
}

export function steamSearchUrl(title: string): string {
  return (
    "https://store.steampowered.com/api/storesearch/?l=english&cc=US&term=" +
    encodeURIComponent(title)
  );
}

// Picks the Steam result that best matches the suggested title; null if nothing is close.
export function pickMatch(title: string, items: SteamItem[]): SteamItem | null {
  const apps = items.filter((i) => !i.type || i.type === "app");
  const want = simplify(title);
  const exact = apps.find((i) => simplify(i.name) === want);
  if (exact) return exact;
  const close = apps.find((i) => {
    const n = simplify(i.name);
    return n.startsWith(want) || want.startsWith(n);
  });
  return close ?? null;
}

export function toCard(s: Suggestion, item: SteamItem): GameCard {
  const price =
    item.price && typeof item.price.final === "number"
      ? item.price.final === 0
        ? "Free"
        : `$${(item.price.final / 100).toFixed(2)}`
      : null;
  return {
    title: item.name,
    reason: s.reason,
    appId: item.id,
    url: `https://store.steampowered.com/app/${item.id}/`,
    image: `https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${item.id}/header.jpg`,
    thumb: item.tiny_image ?? "",
    price,
  };
}

// Used when Steam can't be reached: keep the AI pick, link to a Steam search.
export function fallbackCard(s: Suggestion): GameCard {
  return {
    title: s.title,
    reason: s.reason,
    appId: null,
    url: "https://store.steampowered.com/search/?term=" + encodeURIComponent(s.title),
    image: "",
    thumb: "",
    price: null,
  };
}

export const STEAM_TIMEOUT_MS = 5000;

export async function lookupSteam(
  suggestions: Suggestion[],
  fetchFn: typeof fetch,
  timeoutMs = STEAM_TIMEOUT_MS,
): Promise<GameCard[]> {
  const found = await Promise.all(
    suggestions.map(async (s) => {
      try {
        const res = await fetchFn(steamSearchUrl(s.title), {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`steam ${res.status}`);
        const data = (await res.json()) as { items?: SteamItem[] };
        const item = pickMatch(s.title, data.items ?? []);
        // Steam answered but has no such game: likely a made-up title, drop it.
        return item ? toCard(s, item) : null;
      } catch (err) {
        console.warn("steam_lookup_failed", s.title, String(err));
        return fallbackCard(s);
      }
    }),
  );
  const seen = new Set<string>();
  return found
    .filter((c): c is GameCard => {
      if (!c) return false;
      const k = c.appId !== null ? `app:${c.appId}` : `t:${simplify(c.title)}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, MAX_RESULTS);
}

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}
