# Rebuilding the word and phrase data

`public/data/` is generated; the app only reads it:

| File | What | Used by |
|---|---|---|
| `lex/01.txt` ... `lex/30.txt` | The **shared word list**, one file per word length. Each line is `<tier><word>` or `<tier><word><TAB><flags>`, best first. Tier 1-4: English, very common to obscure (SCOWL). Tier 5: less common English and well-known names. Tier 6: rare English, everyday French / Spanish / German words, lesser names. Tier 7: everything else (obscure foreign words, surnames nobody has heard of). Flags: `e f s d` = English / French / Spanish / German word (a lone `e` is left out), `n` = proper noun. | both tabs |
| `defs/NN/BBB.txt` | **Definitions** for the words of `lex/NN.txt`, in blocks of 2,000 words, line for line. The first line is `#<fingerprint of the block's words>` (the app ignores a block that doesn't match its word list). Then one line per word: senses joined by `¦`, each `<language e/f/s/d><part of speech n/v/a/r/p/o><text>`. English words get up to 2 senses, foreign ones one short sense, names a Wikipedia type ("1997 film") or place description when Wiktionary has none. | both tabs |
| `phrases.txt` | Multi-word phrases and names, best known first | Anagram tab |
| `meta.json` | Build date, pageview days, counts | |

Words are lower-case letters only (`été` is `ete`, `straße` is `strasse`).

## One command

`tools/refresh-data.sh [sample-days]` downloads everything, builds, runs `tools/check-data.mjs`, prints a diff against the
previous data (`tools/diff-data.mjs`) and bumps the service worker cache version.

- Wikipedia pageviews: default 3 sample days from last month, 2 downloads at a time, about 4-5 minutes
  (`tools/refresh-data.sh 5` averages more days). About 700 MB per day is streamed; only a ~20 MB summary per day is kept in
  `~/.cache/a-ragman-solver/views`, so re-runs skip finished days.
- Wiktionary words: **~6 GB streamed the first time** (English 3.4 GB, Spanish 1.1 GB, German 1.1 GB, French 0.6 GB) by
  `tools/fetch-kaikki.sh`, which trims each to one line per entry (`tools/reduce-kaikki.mjs`) and keeps only that
  (~190 MB) in `~/.cache/a-ragman-solver/kaikki`. Later runs reuse it; `AW_REFETCH_WIKT=1 tools/refresh-data.sh` downloads it again.
- Wikipedia short descriptions: ~25,000 titles (one-word names and the best-known bearers of each surname) are looked up through the public API, 50 per request (about 500 requests, 3-5 minutes the first time). Answers are cached in `~/.cache/a-ragman-solver/wikidesc.json`, so later builds only ask for titles they haven't seen; `AW_NO_WIKIDESC=1` builds from the cache without any requests.
- Smaller downloads each run: SCOWL, GeoNames, the Wiktionary title list and FrequencyWords (~100 MB).

Add answers that must always be found to `tools/extra-phrases.txt`; they survive every refresh.

## Doing it by hand

Put these in a scratch folder (e.g. `/tmp/aw-data`), not inside the app, then
`node --max-old-space-size=8000 tools/build-data.mjs <scratch-dir> public/data`:

- SCOWL British wordlists at sizes 35/50/60/70 -> `scowl-35.txt` ... `scowl-70.txt`
  `http://app.aspell.net/create?max_size=35&spelling=GBs&max_variant=0&diacritic=strip&download=wordlist&encoding=utf-8&format=inline`
- GeoNames: `cities15000.zip` (unzip -> `cities15000.txt`), `admin1CodesASCII.txt`, `admin2Codes.txt`, `countryInfo.txt` from `https://download.geonames.org/export/dump/`
- Wiktionary titles: `https://dumps.wikimedia.org/enwiktionary/latest/enwiktionary-latest-all-titles-in-ns0.gz` -> `enwikt-titles.gz`
- Wiktionary words: `tools/fetch-kaikki.sh`, then link or copy its folder as `<scratch-dir>/kaikki` (holds `en.tsv fr.tsv es.tsv de.tsv`)
- Word frequencies: `https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/<lang>/<lang>_full.txt` -> `freq-en.txt freq-fr.txt freq-es.txt freq-de.txt`
- Several days of Wikipedia pageviews (~700 MB each, streamed, not kept): for each day
  `curl -L https://dumps.wikimedia.org/other/pageview_complete/<year>/<year-month>/pageviews-<yyyymmdd>-user.bz2 | bzcat | grep -a '^en\.wikipedia ' | node tools/aggregate-views.mjs > views-<yyyymmdd>.txt`

After changing code, bump `CACHE` in `public/sw.js` (`node tools/bump-cache.mjs`). After changing `public/data`, bump the separate `DATA_CACHE` (`node tools/bump-cache.mjs data`; `refresh-data.sh` does this), so a code update never makes everyone download the ~40 MB of data again.

## How ranking works

Order within a length file is tier, then a score: the best of the word's English frequency, its French / Spanish /
German frequency (a little lower) and, for names, how many people look it up (Wikipedia pageviews, city size, and for
surnames the pageviews of famous people who carry them: "Albert Einstein" credits `einstein`). The cut-offs between tiers
(`EN_TIER5`, `FOREIGN_TIER6`, `FAME_TIER5` in `build-data.mjs`) were set by looking at the data; `tools/lex-report.mjs`
prints counts, coverage probes and size estimates when they need revisiting.

Licences/credits are shown in the app (Cheat panel -> Data sources and the privacy page) and in `NOTICE.md`: SCOWL
(Kevin Atkinson), Wikipedia/Wiktionary (CC BY-SA 4.0), FrequencyWords (CC BY-SA 4.0), GeoNames (CC BY 4.0).
