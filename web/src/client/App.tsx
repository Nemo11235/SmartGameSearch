import { useState, type FormEvent } from "react";

type Lang = "en" | "zh";

interface GameCard {
  title: string;
  reason: string;
  appId: number | null;
  url: string;
  image: string;
  thumb: string;
  price: string | null;
}

const MAX = 200;

const copy = {
  en: {
    title: "Smart Game Picks",
    tagline: "Describe what you feel like playing. AI suggests games, Steam fills in the details.",
    placeholder: "e.g. a cozy farming game I can play with a friend",
    search: "Find games",
    searching: "Thinking…",
    slow: (n: number) => `Still thinking… ${n}s`,
    examples: [
      "Relaxing games for after work",
      "Hard roguelikes with deep builds",
      "Story-rich games under 10 hours",
      "Co-op games for two on one PC",
    ],
    empty: "No matching Steam games found. Try describing it differently.",
    errors: {
      rate_limited: "Too many requests. Please wait a minute and try again.",
      ai_unavailable: "The AI is busy or today's free quota is used up. Please try again later.",
      no_suggestions: "The AI didn't return usable suggestions. Try rephrasing.",
      timeout: "This is taking too long. Please try again.",
      invalid_query: `Please enter 2–${MAX} characters.`,
      default: "Something went wrong. Please try again.",
    } as Record<string, string>,
    free: "Free",
    view: "View on Steam",
    about:
      "Originally a 2024 team project (React + Express + Gemini + Google Search). Rebuilt as a single Cloudflare Worker using Workers AI and the Steam store search.",
    source: "Source on GitHub",
  },
  zh: {
    title: "智能游戏推荐",
    tagline: "说说你想玩什么样的游戏，AI 来推荐，Steam 补充详情。",
    placeholder: "例如：能和朋友一起玩的轻松种田游戏",
    search: "推荐",
    searching: "思考中…",
    slow: (n: number) => `仍在思考… ${n} 秒`,
    examples: ["下班后放松的游戏", "构筑深度高的硬核肉鸽", "10 小时内通关的剧情游戏", "一台电脑双人合作"],
    empty: "没有找到匹配的 Steam 游戏，换个说法试试。",
    errors: {
      rate_limited: "请求太频繁，请一分钟后再试。",
      ai_unavailable: "AI 服务繁忙或今日免费额度已用完，请稍后再试。",
      no_suggestions: "AI 没给出有效推荐，换个说法试试。",
      timeout: "等待时间过长，请重试。",
      invalid_query: `请输入 2–${MAX} 个字符。`,
      default: "出错了，请重试。",
    } as Record<string, string>,
    free: "免费",
    view: "在 Steam 查看",
    about:
      "原为 2024 年的团队项目（React + Express + Gemini + Google 搜索），现重构为单个 Cloudflare Worker，使用 Workers AI 和 Steam 商店搜索。",
    source: "GitHub 源码",
  },
};

function initialLang(): Lang {
  const p = new URLSearchParams(location.search).get("lang");
  if (p === "zh" || p === "en") return p;
  return navigator.language?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export default function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<GameCard[] | null>(null);
  const t = copy[lang];

  async function run(q: string) {
    const trimmed = q.trim();
    if (trimmed.length < 2 || loading) return;
    setQuery(trimmed);
    setLoading(true);
    setError(null);
    setResults(null);
    setElapsed(0);
    const started = Date.now();
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 35_000);
    try {
      const res = await fetch("/api/recommend", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: trimmed, lang }),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(t.errors[data.error] ?? t.errors.default);
      } else {
        setResults(data.results ?? []);
      }
    } catch (err) {
      setError((err as Error)?.name === "AbortError" ? t.errors.timeout : t.errors.default);
    } finally {
      clearTimeout(timer);
      clearInterval(tick);
      setLoading(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    run(query);
  }

  return (
    <div className="page" lang={lang === "zh" ? "zh-CN" : "en"}>
      <header className="top">
        <span className="brand">SMART·GAME·PICKS</span>
        <button
          className="lang"
          onClick={() => setLang(lang === "en" ? "zh" : "en")}
          aria-label="Switch language"
        >
          {lang === "en" ? "中文" : "EN"}
        </button>
      </header>

      <main>
        <section className="hero">
          <h1>{t.title}</h1>
          <p className="tagline">{t.tagline}</p>
          <form className="search" onSubmit={onSubmit}>
            <input
              value={query}
              maxLength={MAX}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.placeholder}
              aria-label={t.placeholder}
              autoFocus
            />
            <button type="submit" disabled={loading || query.trim().length < 2}>
              {loading ? (elapsed >= 6 ? t.slow(elapsed) : t.searching) : t.search}
            </button>
          </form>
          <div className="chips">
            {t.examples.map((ex) => (
              <button key={ex} className="chip" onClick={() => run(ex)} disabled={loading}>
                {ex}
              </button>
            ))}
          </div>
        </section>

        {error && <p className="error" role="alert">{error}</p>}

        {loading && (
          <div className="grid" aria-busy="true">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="card skeleton" />
            ))}
          </div>
        )}

        {results && results.length === 0 && <p className="muted">{t.empty}</p>}

        {results && results.length > 0 && (
          <div className="grid">
            {results.map((g) => (
              <a key={g.url} className="card" href={g.url} target="_blank" rel="noopener noreferrer">
                {g.image ? (
                <img
                  src={g.image}
                  alt=""
                  loading="lazy"
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (g.thumb && img.src !== g.thumb) img.src = g.thumb;
                  }}
                />
                ) : (
                  <div className="noimg">{g.title}</div>
                )}
                <div className="body">
                  <div className="row">
                    <h2>{g.title}</h2>
                    {g.price && <span className="price">{g.price === "Free" ? t.free : g.price}</span>}
                  </div>
                  <p>{g.reason}</p>
                  <span className="view">{t.view} ↗</span>
                </div>
              </a>
            ))}
          </div>
        )}
      </main>

      <footer>
        <p>{t.about}</p>
        <a href="https://github.com/Nemo11235/SmartGameSearch" target="_blank" rel="noopener noreferrer">
          {t.source} ↗
        </a>
      </footer>
    </div>
  );
}
