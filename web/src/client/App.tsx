import { useState, type FormEvent } from "react";

// Estimated progress: rises quickly at first, then slows, never passes 95%
// until the answer arrives (the server doesn't stream real progress).
function estimate(ms: number): number {
  return 0.95 * (1 - Math.exp(-ms / 8000));
}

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
    stages: ["Reading your request…", "AI is picking games…", "Checking Steam for details…", "Almost there…"],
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
    stages: ["正在理解你的需求…", "AI 正在挑选游戏…", "正在查询 Steam 详情…", "马上就好…"],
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
  const [elapsedMs, setElapsedMs] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const elapsed = Math.floor(elapsedMs / 1000);
  const stage = elapsedMs < 2500 ? 0 : elapsedMs < 9000 ? 1 : elapsedMs < 16000 ? 2 : 3;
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
    setElapsedMs(0);
    setFinishing(false);
    const started = Date.now();
    const tick = setInterval(() => setElapsedMs(Date.now() - started), 200);
    let ok = false;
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
        ok = true;
      }
    } catch (err) {
      setError((err as Error)?.name === "AbortError" ? t.errors.timeout : t.errors.default);
    } finally {
      clearTimeout(timer);
      clearInterval(tick);
      setLoading(false);
      // Let the bar fill to 100% and fade before it disappears.
      if (ok) {
        setFinishing(true);
        setTimeout(() => setFinishing(false), 600);
      }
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

        {(loading || finishing) && (
          <div className={`progress${finishing ? " done" : ""}`} role="status" aria-live="polite">
            <div className="progress-head">
              <span className="pad" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 11h4M8 9v4M15 12h.01M18 10h.01" />
                  <path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59l-.9 7.2A2.5 2.5 0 0 0 4.28 18.6c.94 0 1.8-.53 2.22-1.37L7.5 15h9l1 2.23c.42.84 1.28 1.37 2.22 1.37a2.5 2.5 0 0 0 2.48-2.81l-.9-7.2A4 4 0 0 0 17.32 5z" />
                </svg>
              </span>
              <span className="stage">{finishing ? "" : t.stages[stage]}</span>
              <span className="pct">{Math.round((finishing ? 1 : estimate(elapsedMs)) * 100)}%</span>
            </div>
            <div className="bar">
              <div className="fill" style={{ transform: `scaleX(${finishing ? 1 : estimate(elapsedMs)})` }} />
            </div>
          </div>
        )}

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
            {results.map((g, i) => (
              <a key={g.url} className="card reveal" style={{ animationDelay: `${i * 70}ms` }} href={g.url} target="_blank" rel="noopener noreferrer">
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
