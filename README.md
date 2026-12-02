# `@periscopiq/web`

[![CI](https://github.com/periscopiq/periscopiq-web/actions/workflows/ci.yml/badge.svg)](https://github.com/periscopiq/periscopiq-web/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

Browser SDK for [PeriscopIQ](https://periscopiq.com), privacy-first app analytics. It has no
runtime dependencies and defaults to **Zero-ID** mode: no identifier is read, stored or derived,
and timestamps are quantized to the minute. PeriscopIQ also offers an optional Anonymous Cohort
mode, but the web core supports Zero-ID only.

Documentation: https://docs.periscopiq.com

> **Privacy-label wording (draft only; pending legal review):** Suggested store disclosures are
> Apple: **Product Interaction** and, only when enabled, **Diagnostics**; **Not Linked to You**;
> **Not used for tracking**. Google Play: **App interactions** and, only when enabled,
> **Diagnostics**; **not shared**; **no identifiers collected**. These are draft snippets, not
> legal advice or final store answers. Do not describe the SDK as “Data Not Collected” solely
> because it does not use cookies; review the
> [privacy-label guidance](https://docs.periscopiq.com/privacy/privacy-labels/).

## Install

Not yet published to npm. Until it is, install from source:

```sh
git clone https://github.com/periscopiq/periscopiq-web.git
cd periscopiq-web
npm ci
npm run build   # outputs dist/
npm pack        # produces a tarball you can `npm install` in your app
```

Once published: `npm install @periscopiq/web`.

## Usage

```ts
import { init, view, feature, event, value, transition, optOut, optIn } from "@periscopiq/web";

init({
  appId: "app_…",
  ingestKey: "pq_ing_production_…", // write-only ingest key
  appVersion: "1.2.3",
});

view("checkout");
feature("new_checkout");
event("purchase_completed");
value("checkout_total", 42, { unit: "usd" });
transition("onboarding", "signup", "welcome", { stepIndex: 1, params: { source: "email" } });
```

`init` also accepts `endpoint`, `environment`, `batchSize`, `flushIntervalSeconds`, `locale`,
`deviceClass`, `platform`, `osMajor`, `debug`, `dryRun`, and `allowWebdriver`; `configure` is an
alias.

Optional entry points:

- `@periscopiq/web/site`: `bootstrapSite` / `site.iife.js` for strict-CSP static or multi-page
  sites (zero inline `<script>`, configured via `data-*` or `<meta name="pq-*">` tags).
- `@periscopiq/web/spa`: `startAutomaticViews` (supply a normalizer returning static route names,
  never identifiers).
- `@periscopiq/web/web-vitals`: `startWebVitals` (aggregate bucketed LCP/INP/CLS; accepted only
  when diagnostics are enabled for the app).
- `@periscopiq/web/experiments`: in-memory, per-page weighted variant assignment, capped at 1,000
  assignments per page.

Behaviour notes:

- Events are held in memory only and sent as `batch.v1` envelopes. The SDK does not set cookies
  or use localStorage, sessionStorage or IndexedDB, and never stores, logs, or transmits raw
  `userAgent` strings.
- Device class defaults to coarse `phone` / `tablet` / `tv` / `desktop` detection (using pointer
  coarseness, touch points, screen dimensions, and coarse UA keywords without transmitting UA);
  OS major uses `userAgentData.getHighEntropyValues` when available or `0`. Locale is normalized
  to BCP-47 language/script/ISO-region (falling back to `"und"` on invalid browser locales).
- `navigator.globalPrivacyControl === true` suppresses collection; `optIn()` cannot override it.
  `navigator.webdriver === true` is suppressed unless `allowWebdriver: true` is set. `dryRun: true`
  captures without sending; `debug: true` logs diagnostics while still flushing valid events.
  `optOut()` clears pending events. Persisting the visitor's choice is up to your app.
- Regular flushes use `fetch`; page-exit flushes use `sendBeacon` with a `fetch({ keepalive })`
  fallback.

### Strict-CSP static sites (zero `'unsafe-inline'`)

```html
<script
  defer
  src="https://cdn.jsdelivr.net/npm/@periscopiq/web@0.1.0/dist/site.iife.js"
  integrity="sha384-c/Hq3t0QDlI6WnK1rRXRyprzT8a/mU5LeQsvYdOVSTSgwrr1zpdK+Xi8HJ/kSImu"
  crossorigin="anonymous"
  data-app-id="app_…"
  data-ingest-key="pq_ing_production_…"
  data-app-version="1.2.3"
  data-web-vitals="true"
></script>
```

See [`docs/web-quickstart.mdx`](./docs/web-quickstart.mdx) for the quickstart and script-tag
usage. For the script-tag build, use the versioned URL and the SHA-384 value from
[`cdn-integrity.json`](./cdn-integrity.json). Because the package is not yet on npm, the CDN
URLs in the quickstart will not resolve until it is published.

Coding agents: see [`AGENTS.md`](./AGENTS.md) and [`llms.txt`](./llms.txt). Full documentation
is at https://docs.periscopiq.com.

## Development

```sh
npm ci
npm run typecheck
npm test        # builds, then runs vitest
```

The build enforces a gzipped IIFE core size below 6 KiB (6,144 B) and refreshes `cdn-integrity.json`.
`src/vendor/` and `test/vendor/` hold files vendored from the PeriscopIQ monorepo (protocol core
and, for tests only, wire schemas); `fixtures/` holds golden test fixtures.

## Privacy and audit

See the [privacy guarantees](https://docs.periscopiq.com/privacy/guarantees/) and
[privacy-label guidance](https://docs.periscopiq.com/privacy/privacy-labels/). The
[persistence guard](./src/persistence-guard.test.ts) checks production code for storage APIs;
[SDK tests](./src/index.test.ts) cover Zero-ID behavior, identifier-like data rejection, and
wire-schema conformance.

## Licence

MIT, Copyright (c) 2026 PeriscopIQ. See [LICENSE](./LICENSE).
