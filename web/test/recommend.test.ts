import { describe, expect, it, vi } from "vitest";
import {
  extractText,
  lookupSteam,
  normalizeQuery,
  parseSuggestions,
  pickMatch,
  toCard,
} from "../src/worker/recommend";
import { handleRecommend, memoClear, suggest, type Env } from "../src/worker/index";
import { beforeEach } from "vitest";

beforeEach(() => memoClear());

const steamItems = (name: string, id: number) => ({
  items: [{ type: "app", name, id, tiny_image: "t.jpg", price: { currency: "USD", final: 1499 } }],
});

const okLimit = { limit: vi.fn(async () => ({ success: true })) };

function env(aiOut: unknown, limits = okLimit): Env {
  return {
    AI: { run: vi.fn(async () => aiOut) } as any,
    MODEL: "@cf/test",
    RL_IP: limits as any,
    RL_GLOBAL: limits as any,
    ASSETS: {} as any,
  };
}
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;
const post = (body: unknown) =>
  new Request("https://x/api/recommend", { method: "POST", body: JSON.stringify(body) });

describe("normalizeQuery", () => {
  it("trims and collapses whitespace", () => expect(normalizeQuery("  a   b ")).toBe("a b"));
  it("rejects short, long and non-string", () => {
    expect(normalizeQuery("a")).toBeNull();
    expect(normalizeQuery("x".repeat(201))).toBeNull();
    expect(normalizeQuery(42)).toBeNull();
  });
});

describe("parseSuggestions", () => {
  it("handles fences, think blocks and duplicates", () => {
    const text =
      '<think>hmm {"no":1}</think>```json\n{"games":[{"title":"Hades","reason":"fast"},{"title":"hades","reason":"dup"},{"title":"Celeste","reason":"tight"}]}\n```';
    expect(parseSuggestions(text)).toEqual([
      { title: "Hades", reason: "fast" },
      { title: "Celeste", reason: "tight" },
    ]);
  });
  it("returns [] on garbage", () => expect(parseSuggestions("sorry, no")).toEqual([]));
});

describe("extractText", () => {
  it("reads response, object response and choices", () => {
    expect(extractText({ response: "hi" })).toBe("hi");
    expect(extractText({ response: { games: [] } })).toBe('{"games":[]}');
    expect(extractText({ choices: [{ message: { content: "yo" } }] })).toBe("yo");
  });
});

describe("pickMatch / toCard", () => {
  it("prefers exact match, ignores DLC", () => {
    const items = [
      { type: "dlc", name: "Hades", id: 1 },
      { type: "app", name: "Hades II", id: 2 },
      { type: "app", name: "Hades™", id: 3 },
    ];
    expect(pickMatch("Hades", items)?.id).toBe(3);
    expect(pickMatch("Unknown Game", items)).toBeNull();
  });
  it("formats price", () => {
    expect(toCard({ title: "a", reason: "r" }, { name: "A", id: 9, price: { currency: "USD", final: 0 } }).price).toBe("Free");
    expect(toCard({ title: "a", reason: "r" }, { name: "A", id: 9 }).price).toBeNull();
  });
});

describe("lookupSteam", () => {
  it("drops unmatched titles but keeps AI picks when Steam fails", async () => {
    const f = vi.fn(async (url: string) => {
      if (url.includes("Boom")) throw new Error("net");
      if (url.includes("Stardew")) return Response.json(steamItems("Stardew Valley", 413150));
      return Response.json({ items: [] });
    });
    const cards = await lookupSteam(
      [
        { title: "Stardew Valley", reason: "cozy" },
        { title: "Made Up", reason: "x" },
        { title: "Boom", reason: "x" },
      ],
      f as any,
    );
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ appId: 413150, price: "$14.99", url: "https://store.steampowered.com/app/413150/" });
    expect(cards[1]).toMatchObject({ appId: null, title: "Boom", url: "https://store.steampowered.com/search/?term=Boom" });
  });

  it("times out a hanging Steam request", async () => {
    const hang = vi.fn((_u: string, init: RequestInit) =>
      new Promise<Response>((_, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted")))),
    );
    const cards = await lookupSteam([{ title: "Slow", reason: "r" }], hang as any, 20);
    expect(cards[0].appId).toBeNull();
  });
});

describe("handleRecommend", () => {
  const ai = { response: '{"games":[{"title":"Stardew Valley","reason":"cozy"}]}' };
  const fetchFn = vi.fn(async () => Response.json(steamItems("Stardew Valley", 413150)));

  it("returns results", async () => {
    const res = await handleRecommend(post({ query: "farm game" }), env(ai), ctx, { fetch: fetchFn as any, cache: null });
    expect(res.status).toBe(200);
    const data: any = await res.json();
    expect(data.results[0].title).toBe("Stardew Valley");
  });

  it("validates input", async () => {
    const res = await handleRecommend(post({ query: "" }), env(ai), ctx, { fetch: fetchFn as any, cache: null });
    expect(res.status).toBe(400);
  });

  it("rate limits before calling AI", async () => {
    const e = env(ai, { limit: vi.fn(async () => ({ success: false })) });
    const res = await handleRecommend(post({ query: "farm game" }), e, ctx, { fetch: fetchFn as any, cache: null });
    expect(res.status).toBe(429);
    expect((e.AI.run as any).mock.calls).toHaveLength(0);
  });

  it("maps AI failure to 503", async () => {
    const e = env(ai);
    (e.AI.run as any).mockRejectedValueOnce(new Error("4006: daily free allocation exceeded"));
    const res = await handleRecommend(post({ query: "farm game" }), e, ctx, { fetch: fetchFn as any, cache: null });
    expect(res.status).toBe(503);
  });

  it("falls back to the second model", async () => {
    const e = { ...env(ai), FALLBACK_MODEL: "@cf/fallback" };
    (e.AI.run as any).mockRejectedValueOnce(new Error("boom"));
    const res = await handleRecommend(post({ query: "farm game" }), e, ctx, { fetch: fetchFn as any, cache: null });
    expect(res.status).toBe(200);
    expect((e.AI.run as any).mock.calls.map((c: any[]) => c[0])).toEqual(["@cf/test", "@cf/fallback"]);
  });

  it("answers repeated questions from memory without calling AI again", async () => {
    const e = env(ai);
    await handleRecommend(post({ query: "farm game" }), e, ctx, { fetch: fetchFn as any, cache: null });
    const res = await handleRecommend(post({ query: "Farm  game" }), e, ctx, { fetch: fetchFn as any, cache: null });
    expect(res.headers.get("x-cache")).toBe("memory");
    expect((e.AI.run as any).mock.calls).toHaveLength(1);
  });

  it("serves cache hits without touching limits or AI", async () => {
    const cached = Response.json({ query: "farm game", results: [] });
    const cache = { match: vi.fn(async () => cached), put: vi.fn() } as any;
    const e = env(ai);
    const res = await handleRecommend(post({ query: "farm game" }), e, ctx, { fetch: fetchFn as any, cache });
    expect(res).toBe(cached);
    expect((e.AI.run as any).mock.calls).toHaveLength(0);
  });
});

describe("suggest (hedging)", () => {
  const good = { response: '{"games":[{"title":"Celeste","reason":"r"}]}' };
  const never = () => new Promise(() => {});

  it("starts the fallback when the primary is slow and returns its answer", async () => {
    const e = { ...env(good), FALLBACK_MODEL: "@cf/fast" };
    (e.AI.run as any).mockImplementation((m: string) => (m === "@cf/test" ? never() : Promise.resolve(good)));
    const list = await suggest(e, "q", "en", { deadline: 500, hedgeAfter: 20 });
    expect(list[0].title).toBe("Celeste");
  });

  it("prefers a fast primary and never starts the fallback", async () => {
    const e = { ...env(good), FALLBACK_MODEL: "@cf/fast" };
    await suggest(e, "q", "en", { deadline: 500, hedgeAfter: 200 });
    expect((e.AI.run as any).mock.calls.map((c: any[]) => c[0])).toEqual(["@cf/test"]);
  });

  it("gives up at the deadline when both hang", async () => {
    const e = { ...env(good), FALLBACK_MODEL: "@cf/fast" };
    (e.AI.run as any).mockImplementation(never);
    await expect(suggest(e, "q", "en", { deadline: 60, hedgeAfter: 10 })).rejects.toThrow(/timed out/);
  });

  it("rejects when both models fail", async () => {
    const e = { ...env(good), FALLBACK_MODEL: "@cf/fast" };
    (e.AI.run as any).mockRejectedValue(new Error("3040 capacity"));
    await expect(suggest(e, "q", "en", { deadline: 500, hedgeAfter: 10 })).rejects.toThrow(/3040/);
  });
});
