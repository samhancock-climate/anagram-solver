# Xword helper

An offline anagram helper for cryptic crosswords, built as a static PWA: no backend, no dependencies, no build step.

- Letter wheel with answer boxes you can tap to choose where the next letter goes, on one line when they fit and wrapping by word when they would get small; locks, shuffle, place/return.
- **Pattern** tab: choose 3-15 letters, tap a box and type the letters you know (space or `?` skips one), and see every word that fits, most common first. Includes obscure words, names (rivers, counties, states, famous people and places) and French / Spanish / German words, which you can switch off. Shows how many words fit as you type (common / names / other), and a definition under each.
- Word lengths like `3,5` or `3-3,5` (hyphens are shown).
- History of every anagram you've tried, saved on your device.
- **Cheat**: offline search for phrases/names, single words (with definitions, including obscure words, well-known names, and French / Spanish / German words, labelled and ranked last) and word combinations that fit your letters, word lengths and locked letters.
- Works fully offline once loaded (service worker); install it from Safari with Share -> Add to Home Screen.

## Layout

| Path | What |
|---|---|
| `public/` | The deployable site (this is what Cloudflare serves) |
| `public/core.js`, `search.js` | Pure logic (no DOM): board rules, storage validation, search |
| `public/app.js`, `worker.js`, `sw.js` | UI, background search worker, service worker |
| `public/_headers` | Security headers incl. Content-Security-Policy (Cloudflare `_headers` format) |
| `wrangler.jsonc` | Cloudflare deploy config (serves `public/`) |
| `public/data/` | Generated word + phrase lists |
| `tools/` | Data pipeline (`refresh-data.sh`), see `tools/README.md` |
| `tests/` | Unit tests and a headless-Chrome end-to-end test |
| `.claude/skills/refresh-phrase-data/` | Claude Code skill for refreshing the data |

## Develop

```
npm run serve        # http://localhost:8765 (add your Mac's LAN address to try it on a phone)
npm test             # unit tests (no dependencies)
npm run test:e2e     # headless Chrome; set CHROME=/path/to/chrome if not at the macOS default
```

After changing any file in `public/`, bump `CACHE` in `public/sw.js` (`node tools/bump-cache.mjs`) so installed copies update.
Service workers need HTTPS or `localhost`, so offline mode can't be tested over a plain `http://192.168...` address.

## Deploy (Cloudflare Workers static assets)

`wrangler.jsonc` tells Cloudflare to serve the `public/` folder (including its `_headers` file); there is no build step.

1. Cloudflare dashboard -> Workers & Pages -> Create -> connect this Git repository. Keep the project name `anagram-solver`
   (it must match `name` in `wrangler.jsonc`).
2. Build command: *(empty)*. Deploy command: `npx wrangler deploy` (the default). Preview command: the default. Root directory: empty.
3. Optional analytics: the project's Settings -> Web analytics -> Enable (cookieless; the CSP already allows its script).
4. Optional: add a custom domain under the project's Domains & Routes settings.

Every push to `main` deploys.

## Data and licences

Code: MIT (`LICENSE`). Generated data in `public/data/`: CC BY-SA 4.0, with attributions in `NOTICE.md`
and on the in-app Privacy & credits page.
