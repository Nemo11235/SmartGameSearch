# Smart Game Picks — web demo

Click-to-use version of SmartGameSearch, running as one Cloudflare Worker (`smartgamesearch`).

- **Frontend**: Vite + React, served as static assets.
- **API**: `POST /api/recommend {query, lang}` → Workers AI suggests games → Steam store search adds link, cover and price. Titles that Steam cannot find are dropped.
- **No API keys**: Workers AI is a binding; the Steam store search is public.

## Cost and abuse limits

- Workers AI on the Workers Free plan is hard-capped at 10,000 Neurons/day; past that the API returns 503 until 00:00 UTC. No charges.
- Rate limits: 5 requests/min per IP, 40 requests/min site-wide (`ratelimits` in the root `wrangler.jsonc`).
- Queries are limited to 200 characters; identical queries are cached for 24 hours and don't count against limits.
- Models are the `MODEL` and `FALLBACK_MODEL` vars in the root `wrangler.jsonc`. AI calls time out after 20s and Steam lookups after 6s; if Steam is unreachable the AI picks are shown with a Steam search link.

## Develop

```sh
cd web
npm install
npm test
npm run build
cd .. && npx wrangler dev   # from repo root; needs `wrangler login`; Workers AI always runs remotely
```

## Deploy (Cloudflare Workers Builds)

`wrangler.jsonc` is at the repo root and runs the `web/` build itself, so import the repo in
Workers & Pages with default settings: root directory empty, build command empty,
deploy command `npx wrangler deploy`. The Worker name in Cloudflare must match `name` in `wrangler.jsonc`.

The original 2024 code (`client/`, `backend/`) is kept unchanged; it used the Google Custom Search JSON API, which closes on 2027-01-01.
