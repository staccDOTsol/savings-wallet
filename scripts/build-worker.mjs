import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import * as esbuild from "esbuild";

const outDir = resolve(process.cwd(), "dist-worker");
mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [resolve(process.cwd(), "src/worker/index.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outfile: resolve(outDir, "worker.js"),
  minify: true,
  sourcemap: false,
});

console.log("Built dist-worker/worker.js");
