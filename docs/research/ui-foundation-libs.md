# UI foundation: library facts, bundle baseline, release zip, Web Awesome asset path

Research for the ui-foundation stage. Facts were read from the npm registry (`npm view`), a pack and extraction of `@awesome.me/webawesome@3.15.0` into a scratch folder, a local build of the extension, and the repo files named below. Nothing here changes code.

## C1. Latest stable versions and licences

Registry queried with `npm view <pkg> version license dist-tags`.

| Package | Latest stable | Licence | Other dist-tags |
|---|---|---|---|
| `preact` | 11.2.0 | MIT | `beta` 11.0.0-beta.2, `rc` 11.0.0-rc.2, `legacy` 8.5.3 (not used) |
| `@awesome.me/webawesome` | 3.15.0 | MIT | only `latest` |

Use the `latest` tag only. Beta and rc versions are not used.

## C2. Web Awesome component imports and theme CSS

The package `exports` map (read with `npm view @awesome.me/webawesome@3.15.0 exports --json`) contains the wildcard `./dist/components/*`. Each component is imported on its own, by its folder and file name. The paths below were read from the extracted package layout (`dist/components/<folder>/<folder>.js`):

| Component | Import path (module) |
|---|---|
| tabs: `wa-tab-group` | `@awesome.me/webawesome/dist/components/tab-group/tab-group.js` |
| tabs: `wa-tab` | `@awesome.me/webawesome/dist/components/tab/tab.js` |
| tabs: `wa-tab-panel` | `@awesome.me/webawesome/dist/components/tab-panel/tab-panel.js` |
| button | `@awesome.me/webawesome/dist/components/button/button.js` |
| input | `@awesome.me/webawesome/dist/components/input/input.js` |
| switch | `@awesome.me/webawesome/dist/components/switch/switch.js` |
| card | `@awesome.me/webawesome/dist/components/card/card.js` |
| badge | `@awesome.me/webawesome/dist/components/badge/badge.js` |
| progress-bar | `@awesome.me/webawesome/dist/components/progress-bar/progress-bar.js` |
| dialog | `@awesome.me/webawesome/dist/components/dialog/dialog.js` |
| drawer | `@awesome.me/webawesome/dist/components/drawer/drawer.js` |

Each component file has a matching `*.styles.js` file next to it in the same folder. It is imported by the component itself and does not need a separate import.

Theme CSS files to bundle (from the packed file list, under `dist/styles/`):

- `dist/styles/webawesome.css`: the main stylesheet.
- `dist/styles/themes/default.css`: the default theme.
- `dist/styles/themes/awesome.css` and `dist/styles/themes/shoelace.css`: other themes, not needed unless a theme is chosen.
- `dist/styles/color/palettes/default.css` and `dist/styles/color/variants.css`, plus the `variants/*.css` files (brand, danger, neutral, success, warning): colour tokens used by the themes.
- `dist/styles/layers.css` and `dist/styles/native.css`: layer order and native element styling.

Bundle `webawesome.css`, `themes/default.css` and the colour files the theme imports. Leave the other themes out.

## C3. Base path, assets and remote code

- Base path: set by `setBasePath(path)`, exported from `dist/webawesome.loader.js` (the setter lives in the shared chunk that `getBasePath` and `setBasePath` come from). When no base path is set, `getBasePath` resolves it in this order: (1) the `data-webawesome` attribute on an element in the page, resolved to a root-relative path; (2) the `src` of a `<script>` whose URL ends in `webawesome.js`, `webawesome.loader.js` or `webawesome.ssr-loader.js`, with the file name removed. Set `setBasePath` explicitly in the extension, so the path does not depend on the script tag.
- Fonts: no font files (`.woff`, `.woff2`, `.ttf`, `.otf`, `.eot`) are in the package, and no `@font-face` rule is in `dist/styles/`. No font is fetched.
- Grammars: `dist/assets/grammars/*.js` (syntax grammars for the code block component, not used here) and their `LICENSE`. Not loaded by the used components.
- Icons: `wa-icon` is the only component that fetches an asset at runtime. Its class fetches an SVG with `fetch(url, { mode: "cors" })` when the element renders. The default icon library builds the URL on `https://ka-f.fontawesome.com/releases/v7.3.0/svgs/...` (free) or `https://ka-p.fontawesome.com/...` with a kit token (pro). Those are remote SVG files, not code.
- The nine components in C2 import the shared chunk that defines `wa-icon` (side-effect import), so `wa-icon` is registered in the bundle. None of the nine components' templates contains a `<wa-icon>` element, so no icon request is made unless the extension renders `wa-icon` itself. The extension must not render `wa-icon` with the default library without a decision on the remote icon fetch.
- Remote code: none. The loader and the nine components load no script from a URL. The only remote request is the icon SVG above, and only when `wa-icon` renders. Do not import the icon library or the CDN build (`dist-cdn/`) into the extension.

## C4. Build output baseline

Command run: `npm --prefix extension run build` (this runs `tsc --noEmit && node build/build.mjs`). Output folder: `extension/dist/` (git-ignored).

Sizes in bytes, read with `find extension/dist/<browser> -type f -printf '%s %p\n'`:

| File | Chrome | Firefox |
|---|---|---|
| `content.js` | 102527 | 102527 |
| `sidepanelBoot.js` | 144050 | 144050 |
| `background.js` | 104623 | 104623 |
| `bridge.js` | 10442 | 10442 |
| `sidepanel.html` | 220 | 220 |
| `manifest.json` | 654 | 838 |
| Total | 362516 | 362700 |

The two browsers differ only in `manifest.json` (Firefox adds the extension-pages CSP entry).

## C5. Release zip and licence texts

`scripts/release/make_zip.py` does not pick a subset. `dist_files` walks the whole dist folder with `rglob("*")` and keeps every regular file, sorted by posix path. `build_zip` writes each of those files into the zip with a fixed timestamp and mode. So adding the Web Awesome CSS and JS files to the build output puts them in the zip with no change to `make_zip.py`.

Licence texts for the packages in use (licence from `npm view <pkg> license`, or from the package's `LICENSE` file where noted):

- `preact` 11.2.0: MIT. No dependencies.
- `@awesome.me/webawesome` 3.15.0: MIT, `LICENSE.md` in the package root. Its dependencies are listed below.
- Web Awesome dependencies:
  - `lit` 3.x: BSD-3-Clause (checked via its `lit-html`, `lit-element` and `@lit/reactive-element` chain, all BSD-3-Clause).
  - `@lit/react`: BSD-3-Clause (`npm view @lit/react license`).
  - `@lit-labs/ssr`: BSD-3-Clause (`npm view @lit-labs/ssr license`).
  - `@lit-labs/ssr-client`: BSD-3-Clause (`npm view @lit-labs/ssr-client license`).
  - `@lit/context`: MIT (checked).
  - `marked` 11.x: MIT.
  - `nanoid` 5.x: MIT.
  - `microlighter` 2.x: MIT.
  - `@ctrl/tinycolor` 4.1.0: MIT.
  - `@floating-ui/dom` 1.x: MIT.
  - `@konnorr/qr-creator` 1.x: MIT.
  - `@shoelace-style/localize` 3.x: MIT.
  - `composed-offset-position` 0.0.x: MIT (checked on 0.0.6).
  - `@shoelace-style/animations` 1.x: MIT.

Flag: every dependency above is MIT, BSD-3-Clause, ISC or Apache. None is outside the allowed set.

Licence texts in the zip: no. `extension/build/` holds `build.mjs` and `manifest.mjs`. `build.mjs` copies one file (`sidepanel.html`, through `copyFile`) and writes the bundles and the manifest. It copies no `LICENSE` or notice file. So the zip carries no licence text for `preact` or Web Awesome unless a notice file is added to the build output. Adding that notice is a change to `extension/build/build.mjs` for a later task, not part of this document.

## C6. Content script and Firefox CSP

- Content scripts: the manifest matches `http://*/*` and `https://*/*` for the content script (`content_scripts` in `extension/manifest.base.json`). The used Web Awesome components need `customElements` (they register custom elements). Only the side panel (`sidepanelBoot.js`) needs them. The content script must not import any Web Awesome component. The content script runs in the page, so a component there would register elements in the host page.
- Firefox CSP: the Firefox manifest sets `extension_pages` to `script-src 'self';` (from `GECKO_EXTENSION_PAGES_CSP` in the build manifest script). This blocks inline `<script>` and `eval`. It does not set `style-src`, so inline styles and styles set through JavaScript (`element.style`, `adoptedStyleSheets`, Lit's style binding) stay allowed. Web Awesome and Lit set styles through CSSOM and adopted stylesheets, which the CSP does not block.

## Open items

None for this document. The tab-group and tab-panel paths, the base path setter, the icon fetch and the licences of the three `@lit` packages are answered above. The build does not copy licence texts (C5); adding a notice file is a later task.
