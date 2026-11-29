import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const outputDirectory = new URL("../dist/", import.meta.url);
mkdirSync(outputDirectory, { recursive: true });

const shared = (entryPoint) => ({
  entryPoints: [new URL(entryPoint, import.meta.url).pathname],
  bundle: true,
  minify: true,
  platform: "browser",
  target: ["es2020"],
  legalComments: "none",
});

await Promise.all([
  build({
    ...shared("../src/index.ts"),
    format: "esm",
    outfile: new URL("index.js", outputDirectory).pathname,
  }),
  build({
    ...shared("../src/index.ts"),
    format: "cjs",
    outfile: new URL("index.cjs", outputDirectory).pathname,
  }),
  build({
    ...shared("../src/index.ts"),
    format: "iife",
    globalName: "PeriscopIQ",
    outfile: new URL("index.iife.js", outputDirectory).pathname,
  }),
  build({
    ...shared("../src/web-vitals.ts"),
    format: "esm",
    outfile: new URL("web-vitals.js", outputDirectory).pathname,
  }),
  build({
    ...shared("../src/web-vitals.ts"),
    format: "iife",
    globalName: "PeriscopIQWebVitals",
    outfile: new URL("web-vitals.iife.js", outputDirectory).pathname,
  }),
  build({
    ...shared("../src/spa.ts"),
    format: "esm",
    outfile: new URL("spa.js", outputDirectory).pathname,
  }),
  build({
    ...shared("../src/spa.ts"),
    format: "iife",
    globalName: "PeriscopIQSPA",
    outfile: new URL("spa.iife.js", outputDirectory).pathname,
  }),
  build({
    ...shared("../src/experiments.ts"),
    bundle: false,
    format: "esm",
    outfile: new URL("experiments.js", outputDirectory).pathname,
  }),
]);

const gzipBytes = gzipSync(readFileSync(new URL("index.iife.js", outputDirectory))).byteLength;
if (gzipBytes >= 4.75 * 1024) {
  throw new Error(`@periscopiq/web core is ${gzipBytes} gzip bytes; limit is under 4864`);
}
console.log(`@periscopiq/web IIFE core: ${gzipBytes} gzip bytes (limit: <4864)`);

const integrity = (filename) =>
  `sha384-${createHash("sha384")
    .update(readFileSync(new URL(filename, outputDirectory)))
    .digest("base64")}`;
const manifest = {
  version: JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version,
  scripts: {
    "index.iife.js": integrity("index.iife.js"),
    "spa.iife.js": integrity("spa.iife.js"),
    "web-vitals.iife.js": integrity("web-vitals.iife.js"),
  },
};
writeFileSync(
  new URL("../cdn-integrity.json", import.meta.url),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
console.log(`@periscopiq/web CDN SRI: ${JSON.stringify(manifest.scripts)}`);
