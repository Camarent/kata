# Scan page fixtures

One folder per page: `<id>/page.md` (the page text), `<id>/truth.json` (what a correct scan stores),
`<id>/lines.txt` (one hand-written D10 output whose POINT quotes are copied from `page.md`).

`lines.txt` uses the BLOCK and CONCEPT format of the scan extract reply: a `BLOCK: <id>` line, then
`CONCEPT: <word> | <name> | <definition>` lines for the concepts of that block, then its row lines
(POINT, CONTEXT, MENTIONED, EDGE).

Source: the test-pages v2 set, read only, outside this repo. Wikipedia text is licensed under
CC BY-SA 4.0 (Wikipedia text reuse policy). Attribution: "Rubber duck debugging", Wikipedia,
https://en.wikipedia.org/wiki/Rubber_duck_debugging, CC BY-SA 4.0.

`a-07/page.md` holds the taught tree and the See also line of that page, not the full article.
