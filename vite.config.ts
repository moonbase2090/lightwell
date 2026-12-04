import { defineConfig, type Plugin } from "vite";

/**
 * The embed build is a viewer a page frames and hands a map to (see src/map-sources/handed.ts).
 * The policy below lets it load its own files and nothing else: no fetch, no XHR, no sockets,
 * no remote images, fonts, frames or forms.
 */
const EMBED_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function embedPolicy(): Plugin {
  return {
    name: "lightwell-embed-policy",
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: EMBED_CONTENT_SECURITY_POLICY },
        injectTo: "head-prepend",
      },
    ],
  };
}

export default defineConfig(({ mode }) => mode === "embed"
  ? {
      // Relative URLs let a page host the build under any path.
      base: "./",
      build: { outDir: "dist-embed" },
      define: { "import.meta.env.VITE_HANDED_MAP": JSON.stringify("true") },
      plugins: [embedPolicy()],
    }
  : {});
