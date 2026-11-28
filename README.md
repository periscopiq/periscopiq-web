# `@periscopiq/web`

Zero-ID browser SDK with no runtime dependencies. The core exposes ESM, CommonJS, and a
script-tag IIFE (`PeriscopIQ`). Optional SPA tracking and Web Vitals are separately bundled to
keep the core small.

Coding agents (Claude Code, Cursor, Codex): read [`AGENTS.md`](./AGENTS.md) (also pointed to by
[`llms.txt`](./llms.txt)). It is generated from `docs/sdk/spec.md` and the package's
`agent-guide.json`; regenerate with `pnpm sdk:guides:generate` from the repository root.

## npm

```sh
npm install @periscopiq/web
```

```ts
import { init, view, feature, event, value, optOut, optIn } from "@periscopiq/web";
import { variant } from "@periscopiq/web/experiments";
import { startAutomaticViews } from "@periscopiq/web/spa";
import { startWebVitals } from "@periscopiq/web/web-vitals";

init({
  appId: "app_…",
  ingestKey: "pq_ing_production_…",
  appVersion: "1.2.3",
});

view("checkout", { params: { source: "email" } });
feature("new_checkout");
event("purchase_completed");
value("checkout_total", 42, { unit: "usd" });

const checkoutVariant = variant("checkout_redesign", ["control", "treatment"], [1, 1]);
event("checkout_completed", {
  params: { experiment: "checkout_redesign", variant: checkoutVariant },
});

// Supply static route names. Never return user or resource identifiers.
startAutomaticViews(
  (name) => view(name),
  (pathname) =>
    pathname === "/checkout"
      ? "page.checkout"
      : pathname.startsWith("/orders/")
        ? "page.orders.id"
        : "page.other",
);

// Enable aggregate Web Vitals only when diagnostics are enabled for this app.
startWebVitals((name, bucketedValue, unit) => value(name, bucketedValue, { unit }));
```

`init` also accepts `endpoint`, `environment`, `batchSize`, `flushIntervalSeconds`, `locale`,
`deviceClass`, `platform`, `osMajor`, and `debug`. `configure` is an alias for `init`. Zero-ID is the only mode
supported by this web core. Events are volatile, held in memory, and sent in schema-validated
`batch.v1` envelopes. GPC suppresses collection and delivery; `optOut()` clears pending events and
`optIn()` cannot override GPC.

Regular flushes use authenticated `fetch`; hidden-page/page-exit flushes use `sendBeacon`, with
`fetch({ keepalive: true })` when the browser refuses the beacon. Since `sendBeacon` cannot set
authorization headers, it posts to `/v1/ingest/beacon` with a bounded `text/plain` body containing
the ingest key, an idempotency UUID, and the unchanged JSON envelope. The worker immediately
extracts these values in memory and runs the same auth, schema, privacy, quota, and queue pipeline;
the key is never put in the URL or logged. Configure a write-only ingest key for the target
environment; never use a management credential.

The web build and browser-global tests run through the normal workspace commands. To validate the
bundle gate directly, run
`pnpm --filter @periscopiq/web build`.

The MCP-generated TypeScript example in `examples/mcp-generated.ts` is typechecked as part of that
build, keeping the generated snippet aligned with the published Web SDK API.

The SDK does not read user-agent strings or create/read cookies, localStorage, sessionStorage, or
IndexedDB. It requests only the `platformVersion` user-agent client hint, reduces that to a major
version in memory, and uses the low-entropy `mobile` bit for a coarse phone/desktop value. Where
the hint is unavailable the OS major is `0`. It sends the app version and locale as coarse context.

`startAutomaticViews` listens to `pushState`, `replaceState`, and `popstate`, including the
initial route. It reads only `location.pathname`; query strings and fragments are not inspected.
The default normalizer replaces every path segment with `id`; pass a normalizer for your
application's static route vocabulary, ensuring it never returns identifiers or user-provided
values. Identical normalized route names are deduplicated.

`startWebVitals` observes LCP, INP and CLS and reports fixed bucket representatives on page hide.
It does not send raw measurements. LCP/INP are `ms` duration diagnostics; CLS is a unitless
`score`. Ingest validates the exact metric-specific buckets and requires the app's diagnostics
opt-in. The dashboard Performance view displays small-count-suppressed histogram estimates for
LCP/INP and a bucket-representative average for CLS, not raw samples.

## Script-tag CDN

Use the immutable versioned URL and its matching SHA-384 value from
[`cdn-integrity.json`](./cdn-integrity.json). For version `0.1.0`:

```html
<script
  src="https://cdn.jsdelivr.net/npm/@periscopiq/web@0.1.0/dist/index.iife.js"
  integrity="sha384-kdn/G5s4mZqydJbQkAHtkEgmNiis6zJWlRj31AIcEfscWWDYoDOxCu7isVbcQtic"
  crossorigin="anonymous"
></script>
<script
  src="https://cdn.jsdelivr.net/npm/@periscopiq/web@0.1.0/dist/spa.iife.js"
  integrity="sha384-aMSgpmxlgOuE/tahRoUlWw5eP8DzmDH683id8mIv9M1CFg3dLHsjQaJSH0F67YR8"
  crossorigin="anonymous"
></script>
<script
  src="https://cdn.jsdelivr.net/npm/@periscopiq/web@0.1.0/dist/web-vitals.iife.js"
  integrity="sha384-gUHpqYk2z6fGLoN/MEVUaKAQ6XBTAqFERmzt11ziIDbLT1KkcAuuK1LW5FXDn7jI"
  crossorigin="anonymous"
></script>
<script>
  PeriscopIQ.init({ appId: "app_…", ingestKey: "pq_ing_production_…", appVersion: "1.2.3" });
  PeriscopIQSPA.startAutomaticViews((name) => PeriscopIQ.view(name));
  PeriscopIQWebVitals.startWebVitals((name, bucketedValue, unit) =>
    PeriscopIQ.value(name, bucketedValue, { unit }),
  );
</script>
```

Use only a versioned CDN URL with the SRI value generated for that exact file. The build updates
`cdn-integrity.json` whenever the browser scripts change.

## Publishing

Configure npm trusted publishing for `sioakim/periscopiq.com` and the
`.github/workflows/publish-web-sdk.yml` workflow. After the `main` commit is CI-green, dispatch
**Publish Web SDK** from `main`. The workflow runs package lint, typecheck and tests, then invokes:

```sh
npm publish --access public --provenance
```

`prepublishOnly` rebuilds all entry points and refreshes the integrity manifest. GitHub Actions
uses npm OIDC trusted publishing; no long-lived npm token is stored. The workflow rejects
non-`main` refs. Never publish from a working branch or with provenance disabled.

## Build and tests

```sh
pnpm --filter @periscopiq/web build
pnpm --filter @periscopiq/web exec vitest run
```

The build enforces a gzipped IIFE core size below 3 KiB. Optional modules are separate bundles.
