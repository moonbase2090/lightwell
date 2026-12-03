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

## Who may hand in a map

The viewer accepts a map only from the page that framed or opened it, or from its own window. Add `?parentOrigin=<origin>` to the viewer's URL to also require that origin. Messages from any other window are ignored.

## Try it locally

```sh
npm run build:embed
npm run preview -- --outDir dist-embed
```

Open the preview, then in the browser console post a map the same way a page would, for example with `window.postMessage({ type: "lightwell:map", facts, annotations }, "*")`. `e2e/embed.spec.ts` covers the handoff, a live replacement, the origin pin and the policy.
