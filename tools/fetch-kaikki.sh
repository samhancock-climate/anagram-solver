#!/usr/bin/env bash
# Streams the kaikki.org Wiktionary extracts (English, French, Spanish, German) through tools/reduce-kaikki.mjs and
# keeps only the reduced files in ~/.cache/a-ragman-solver/kaikki. Two downloads at a time. Skips languages already cached.
#   tools/fetch-kaikki.sh [force [fr es de en ...]]    (force with language codes refreshes only those)
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${AW_KAIKKI:-$HOME/.cache/a-ragman-solver/kaikki}"
mkdir -p "$OUT"
one() { # <Language> <code>
  local lang="$1" code="$2"
  if [[ -n "${ONLY:-}" && " $ONLY " != *" $code "* ]]; then echo "$lang: skipped"; return; fi
  if [[ -s "$OUT/$code.tsv" && "${FORCE:-}" != force ]]; then echo "$lang: cached"; return; fi
  echo "$lang: downloading…"
  curl -fsL --retry 3 "https://kaikki.org/dictionary/$lang/kaikki.org-dictionary-$lang.jsonl" \
    | node tools/reduce-kaikki.mjs > "$OUT/$code.tsv.part"
  mv "$OUT/$code.tsv.part" "$OUT/$code.tsv"
  echo "$lang: done ($(wc -l < "$OUT/$code.tsv") entries)"
}
FORCE="${1:-}"
ONLY="${*:2}"
(one French fr; one German de) &
(one English en; one Spanish es) &
wait
