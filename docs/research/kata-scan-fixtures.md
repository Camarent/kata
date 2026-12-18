# kata-scan fixtures: benchmark page text for six hard pages

Source of truth: the test-pages v2 folder in the main checkout, `.notes/test-pages/v2/`. It is untracked and read only. Nothing is copied into this repo. Each path below is relative to the main checkout root.

Search done: a file-name glob for `a-07` across the workspace parent (`/home/cam/workspace`) found the v2 folder. Each of the six ids then resolved to one file in that folder. The model-host repo (`/home/cam/workspace/model-host`) was also searched: its `bench/` samples and the rest of the repo were checked by file name and by content for the six ids, with no match. Those samples do not hold these pages, so the v2 folder stays the only source. No page is marked not recoverable.

Licence: the page files and the INDEX files state no licence. The Wikipedia pages come from the plain-text extract API (site text is CC BY-SA 4.0 under Wikipedia's policy, general knowledge, not checked in the files). The Quanta page (b-09) is a news site page; its reuse terms are not stated in the file and it must not be redistributed.

| id | page text path (in main checkout) | size (bytes) | licence |
|---|---|---|---|
| a-07 | `.notes/test-pages/v2/a-07-wikipedia-rubber-duck-debugging.md` | 3831 | not stated in file; Wikipedia text, CC BY-SA 4.0 by site policy |
| a-09 | `.notes/test-pages/v2/a-09-wikipedia-deadlock.md` | 12375 | not stated in file; Wikipedia text, CC BY-SA 4.0 by site policy |
| b-02 | `.notes/test-pages/v2/b-02-iron-deficiency-anemia.md` | 21442 | not stated in file; Wikipedia text, CC BY-SA 4.0 by site policy |
| b-07 | `.notes/test-pages/v2/b-07-glossary-of-sewing.md` | 18768 | not stated in file; Wikipedia text, CC BY-SA 4.0 by site policy |
| b-08 | `.notes/test-pages/v2/b-08-marine-chronometer.md` | 16249 | not stated in file; Wikipedia text, CC BY-SA 4.0 by site policy |
| b-09 | `.notes/test-pages/v2/b-09-quanta-year-in-physics-2025.md` | 8281 | not stated in file; Quanta Magazine page, reuse terms not stated |
