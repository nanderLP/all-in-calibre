import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Writes sw.js with the list of files the app needs offline. Its version changes whenever one of them does. */
function serviceWorker(): Plugin {
  return {
    name: "service-worker",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        // Every browser with service workers takes the .woff2 fonts.
        const files = Object.keys(bundle).filter((file) => file.startsWith("assets/") && !file.endsWith(".woff")).sort();
        const source = readFileSync("src/web/sw.js", "utf8");
        const page = bundle["index.html"];
        const version = createHash("sha256").update(JSON.stringify(files)).update(source).update(page?.type === "asset" ? page.source : "").digest("hex").slice(0, 12);
        const kept = ["/", "/manifest.webmanifest", ...files.map((file) => `/${file}`)];
        this.emitFile({ type: "asset", fileName: "sw.js", source: source.replace("__VERSION__", version).replace("__FILES__", JSON.stringify(kept)) });
      },
    },
  };
}

export default defineConfig({
  root: "src/web",
  plugins: [react(), serviceWorker()],
  build: { outDir: "../../dist/web", emptyOutDir: true },
  server: { proxy: { "/api": "http://localhost:3000" } },
});
