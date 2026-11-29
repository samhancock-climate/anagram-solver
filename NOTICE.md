# Third-party data and notices

The app's code (see `LICENSE`) is separate from the generated data in `public/data/`, which is derived from:

| Source | What we use | Licence |
|---|---|---|
| [SCOWL / ESDB](https://wordlist.aspell.net) (British -ise spelling) | the core English word list and its commonness tiers | Permissive notice, below |
| [Wiktionary](https://en.wiktionary.org) via [kaikki.org](https://kaikki.org/) ([wiktextract](https://github.com/tatuylonen/wiktextract) by Tatu Ylonen) | obscure English words and inflected forms, French / Spanish / German words, proper nouns | CC BY-SA 4.0 |
| [FrequencyWords](https://github.com/hermitdave/FrequencyWords) by Hermit Dave (from OpenSubtitles) | how common each word is, used to rank results | CC BY-SA 4.0 |
| [Wikipedia](https://en.wikipedia.org) | article titles, ranked by [Wikimedia pageview data](https://dumps.wikimedia.org/other/pageview_complete/), and the short descriptions of the best-known people, places and works (via the public API) | CC BY-SA 4.0 |
| [Wiktionary](https://en.wiktionary.org) | titles of multi-word entries | CC BY-SA 4.0 |
| [GeoNames](https://www.geonames.org) | names of cities with population >= 15,000, and of countries, states / provinces and counties | CC BY 4.0 |

## SCOWL / ESDB notice

Copyright 2000-2026 by Kevin Atkinson

Permission to use, copy, modify, distribute, and sell any part of the English Speller Database (ESDB, previously
known as SCOWLv2), or word lists created from it, is hereby granted without fee, provided that the above copyright
notice appears in all copies and that both the above copyright notice and this notice appear in supporting
documentation. Kevin Atkinson makes no representations about the suitability of this database for any purpose. It is
provided "as is" without express or implied warranty.

ESDB is derived from many sources, most of which are in the Public Domain. Data from the Corpus of Contemporary
American English (COCA) was also used. The primary source of words for ESDB comes from 12dicts and ENABLE2K, both in
the Public Domain.

## Share-alike

The derived word and phrase lists contain words and titles from Wikipedia and Wiktionary, so `public/data/` is shared under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) with the attributions above.
