# Embed viewer

`npm run build:embed` builds the web viewer for a page to frame. It writes `dist-embed/`, which uses relative URLs and can be hosted under any path. The UI is the same as the desktop app's web viewer. The checked-in preview maps are not offered: the page hands the viewer its map.

The viewer makes no network requests for data. The build's Content Security Policy sets `connect-src 'none'`, so a script cannot fetch, open a socket or send a beacon, and it allows no remote images, fonts, frames or forms. It loads only its own files.

## Handing a map to the viewer

1. The viewer posts `{ "type": "lightwell:ready" }` to its parent (or opener) once it is listening.
2. The page posts the map to the viewer:

   ```js
   viewer.contentWindow.postMessage(
     { type: "lightwell:map", facts, annotations },
     viewerOrigin,
   );
   ```

   `facts` is schema v1 output from `lightwell extract`. `annotations` is optional; without it the map has no notes.
3. A later `lightwell:map` message replaces the map, so a page can show a quick map first and a fuller one after. The viewer shows an error for a map it cannot read.

Until the first map arrives the viewer shows its loading screen.

## Showing a block's source

A page that can read the project's files turns the source panel on. The viewer never reads files itself.

1. Offer files by adding `source: true` to the `lightwell:map` message, or by posting `{ "type": "lightwell:source-ready" }` once files can be read. Without an offer the viewer behaves as before and shows no source.
2. When a module block is selected, the viewer posts `{ "type": "lightwell:source-request", "id", "blockId", "path" }` to its parent. `path` is the block's `sourcePath`, relative to the project folder.
3. The page answers with `{ "type": "lightwell:source", "id", "path", "content" }` or `{ "type": "lightwell:source", "id", "error" }`. `id` is the request's id. A later request replaces an earlier one that has not been answered.

`error` is one of:

| error | meaning | viewer shows |
| --- | --- | --- |
| `too-large` (with `bytes`) | the file is too big to send | its size and that it is not shown |
| `binary` | the file is not text | that it is not shown |
| `starting` | files cannot be read yet | waits, then asks again |
| `outside-root` | the path leaves the project folder | that it is outside the project folder |
| `not-found` | no such file | that it is not in the project folder |

Any other value is shown as a generic "could not be read" note.

The panel is read-only: it has no open-in-editor button and no editor settings, and it scrolls to the block's declaration. The page decides what may be read, so it must resolve the path inside the project folder and refuse anything outside, including links that point out.

## Who may hand in a map

The viewer accepts a map only from the page that framed or opened it, or from its own window. Add `?parentOrigin=<origin>` to the viewer's URL to also require that origin. Messages from any other window are ignored.

## Try it locally

```sh
npm run build:embed
npm run preview -- --outDir dist-embed
```

Open the preview, then in the browser console post a map the same way a page would, for example with `window.postMessage({ type: "lightwell:map", facts, annotations }, "*")`. `e2e/embed.spec.ts` covers the handoff, the source requests, a live replacement, the origin pin and the policy.
