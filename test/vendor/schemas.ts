// Vendored from the PeriscopIQ monorepo (@periscopiq/schemas); test-only. MIT License, Copyright (c) 2026 PeriscopIQ.
import { z } from "zod";

/** Version of the shared wire-schemas package. */
export const VERSION = "0.1.0" as const;

/**
 * Batch envelope wire schema v1 (`batch.v1`).
 *
 * The wire format is the contract between every SDK and the platform. It must be versioned,
 * minimal and incapable of carrying identifiers in Zero-ID mode.
 *
 * One shared constraint set feeds three surfaces:
 * - `batchV1Schema` (zod) — the type-level definition and the source of the exported JSON Schema
 *   (`pnpm --filter @periscopiq/schemas gen:json`).
 * - The committed JSON Schema at `json/batch.v1.schema.json` — shape + limits; the committed
 *   JSON Schema is guarded by a test comparing it to the zod-generated one.
 * - `validateBatch` — the primary runtime gate. It enforces the UTF-8 byte cap before parsing,
 *   runs the same zod schema, then applies the semantic rules that cannot live in the JSON
 *   Schema (Zero-ID coarse timestamps, `cohortHash` required on every cohort event, cohort
 *   fields forbidden in Zero-ID mode). It returns STABLE reason codes and fixed field labels so
 *   that diagnostics never echo an arbitrary key or value.
 *
 * If the two ever disagree the committed JSON Schema is wrong — the file at
 * `json/batch.v1.schema.json` is regenerated from the zod schema and guarded by a test.
 */

/** Wire privacy mode value: Zero-ID (default) and Anonymous Cohort. */
export const PRIVACY_MODE_WIRE_VALUES = ["zero_id", "cohort"] as const;
export type PrivacyModeWireValue = (typeof PRIVACY_MODE_WIRE_VALUES)[number];

/** Event types carried in a batch. */
export const EVENT_TYPES = [
  "view",
  "feature",
  "event",
  "value",
  "session",
  "info",
  "error",
  "transition",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Duration units which opt a `value` event into diagnostics histogram aggregation. */
export const DURATION_VALUE_UNITS = ["ns", "us", "ms", "s", "min", "h"] as const;
export type DurationValueUnit = (typeof DURATION_VALUE_UNITS)[number];

/**
 * Fixed log-linear duration buckets, normalized to milliseconds. Each interval includes its
 * lower edge and excludes its upper edge; the first bucket is <1 ms and the last is >=32768 ms.
 */
export const DURATION_HISTOGRAM_BUCKETS = [
  "lt_1ms",
  "1_2ms",
  "2_4ms",
  "4_8ms",
  "8_16ms",
  "16_32ms",
  "32_64ms",
  "64_128ms",
  "128_256ms",
  "256_512ms",
  "512_1024ms",
  "1024_2048ms",
  "2048_4096ms",
  "4096_8192ms",
  "8192_16384ms",
  "16384_32768ms",
  "32768ms_plus",
] as const;
export type DurationHistogramBucket = (typeof DURATION_HISTOGRAM_BUCKETS)[number];

const DURATION_UNIT_TO_MILLISECONDS: Record<DurationValueUnit, number> = {
  ns: 1e-6,
  us: 1e-3,
  ms: 1,
  s: 1000,
  min: 60_000,
  h: 3_600_000,
};

/** Canonical path shape emitted by the browser SDK; query strings are never part of a path. */
export const WEB_PATH_REGEX = /^\/(?:[a-z0-9._~-]{1,64}(?:\/[a-z0-9._~-]{1,64})*)?$/;
/** Referrer dimensions contain a hostname only, never a URL or IP address. */
export const WEB_REFERRER_DOMAIN_REGEX =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/;
/** Bounded campaign tokens; free text and identifier-like values are rejected server-side. */
export const WEB_UTM_VALUE_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const webPageSchema = z.strictObject({
  path: z.string().max(512).regex(WEB_PATH_REGEX),
  referrerDomain: z.string().max(253).regex(WEB_REFERRER_DOMAIN_REGEX).optional(),
  utmSource: z.string().max(64).regex(WEB_UTM_VALUE_REGEX).optional(),
  utmMedium: z.string().max(64).regex(WEB_UTM_VALUE_REGEX).optional(),
  utmCampaign: z.string().max(64).regex(WEB_UTM_VALUE_REGEX).optional(),
});
const DURATION_BUCKET_UPPER_EDGES_MS = [
  1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768,
] as const;

/** Map a non-negative numeric duration to the fixed, millisecond-based histogram vocabulary. */
export function durationHistogramBucket(
  value: number,
  unit: DurationValueUnit,
): DurationHistogramBucket {
  const milliseconds = value * DURATION_UNIT_TO_MILLISECONDS[unit];
  const edgeIndex = DURATION_BUCKET_UPPER_EDGES_MS.findIndex((edge) => milliseconds < edge);
  if (edgeIndex === -1) return "32768ms_plus";
  return DURATION_HISTOGRAM_BUCKETS[edgeIndex]!;
}

/** Whether a value event's unit denotes a duration and therefore requires diagnostics opt-in. */
export function isDurationValueUnit(unit: unknown): unit is DurationValueUnit {
  return typeof unit === "string" && (DURATION_VALUE_UNITS as readonly string[]).includes(unit);
}

/**
 * Bucket edges for a `session` event's bucketed duration (seconds):
 * `lt10s` (< 10s), `10-30s` (10–29s), `30s-1m` (30–59s), `1-3m` (1–2 min),
 * `3-10m` (3–9 min), `10-30m` (10–29 min), `30m+` (30 min and up). The SDK
 * MUST pin the duration to one of these edges and emit the bucket name; the
 * server stores the bucket name verbatim (never a raw duration).
 */
export const DURATION_BUCKET_VALUES = [
  "lt10s",
  "10-30s",
  "30s-1m",
  "1-3m",
  "3-10m",
  "10-30m",
  "30m+",
] as const;
export type DurationBucket = (typeof DURATION_BUCKET_VALUES)[number];

/**
 * Bucket edges for a `session` event's bucketed view count. The SDK MUST pin
 * the count to one of these buckets and emit the bucket name:
 * `0` (0 views), `1` (1 view), `2-3` (2–3 views), `4-6` (4–6 views), `7-10`
 * (7–10 views), `11-20` (11–20 views), `21+` (21+ views). The server stores the
 * bucket name verbatim (never a raw count).
 */
export const VIEWS_BUCKET_VALUES = ["0", "1", "2-3", "4-6", "7-10", "11-20", "21+"] as const;
export type ViewsBucket = (typeof VIEWS_BUCKET_VALUES)[number];

/** Maximum distinct feature names a single `session` event may carry. */
export const MAX_FEATURES_PER_SESSION = 20;

/** Environment tagging (per #49): the values the ingest worker is allowed to receive.
 * Production is the default scope; testflight carries TestFlight traffic; debug carries debug data
 * which gets a small monthly allowance and never consumes production quota. */
export const ENV_VALUES = ["production", "testflight", "debug"] as const;
export type EnvValue = (typeof ENV_VALUES)[number];

/** Platform identifiers. */
export const PLATFORM_VALUES = [
  "ios",
  "android",
  "web",
  "macos",
  "windows",
  "linux",
  "server",
  "tvos",
  "other",
] as const;
export type PlatformValue = (typeof PLATFORM_VALUES)[number];

/** Device classes. */
export const DEVICE_CLASS_VALUES = [
  "phone",
  "tablet",
  "desktop",
  "tv",
  "watch",
  "headset",
  "other",
] as const;
export type DeviceClassValue = (typeof DEVICE_CLASS_VALUES)[number];

// --- Limits (exported so SDKs and tests can pin against them) --------------------------------
//
// These constants are the single source of truth for shape, JSON Schema generation and the
// runtime gate. `validateBatch` additionally enforces the UTF-8 byte cap and the semantic
// per-mode rules.

/** Maximum accepted batch body size in bytes (UTF-8 encoded JSON). */
export const MAX_BATCH_BYTES = 64 * 1024;

/** Maximum number of events in a single batch. */
export const MAX_EVENTS_PER_BATCH = 100;

/** Maximum number of params on a single event. */
export const MAX_PARAMS_PER_EVENT = 10;

/** Maximum key length for a param name (characters). */
export const MAX_PARAM_KEY_LENGTH = 32;

/** Maximum string length for a param value (characters). */
export const MAX_PARAM_VALUE_LENGTH = 100;

/** Maximum unit length on a `value` event (characters). */
/** Matches the pre-sink unit policy in @periscopiq/privacy (`^[a-z][a-z0-9_]{0,15}$`). */
export const MAX_UNIT_LENGTH = 16;

/** Maximum name length in characters (the first character is required). */
export const MAX_NAME_LENGTH = 64;

/** Maximum safe integer accepted anywhere (ts, osMajor, sessionSeq). */
export const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;

/** Last Unix-second timestamp supported by the platform (9999-12-31T23:59:59Z). */
export const MAX_EVENT_TIMESTAMP_SECONDS = 253_402_300_799;

/** Event name grammar: lowercase letter then up to 63 chars of `[a-z0-9_.]`. */
export const NAME_REGEX = /^[a-z][a-z0-9_.]{0,63}$/;

/** Flow namespace grammar: lowercase letter then up to 47 chars of `[a-z0-9_-]` (1-48 chars). */
export const FLOW_NAME_REGEX = /^[a-z][a-z0-9_-]{0,47}$/;

/** Transition stage-name grammar: same bounded vocabulary as an event name. */
export const STAGE_NAME_REGEX = NAME_REGEX;

/** Maximum step index on a transition event (1..20). */
export const MAX_STEP_INDEX = 20;

/** Maximum params on a transition event — only low-cardinality segmentation keys. */
export const MAX_TRANSITION_PARAMS = 2;

// --- The reserved `app.*` namespace for automatic SDK lifecycle events (#177) ---------------
//
// `app.*` is a RESERVED namespace. Only the four documented automatic lifecycle events are
// accepted at the wire gate, all as `type: "event"` events; any other `app.*` name — and any
// documented name on any other event type — is rejected with `E_RESERVED_NAME`. The
// shape-level grammar accepts any `app.*`-shaped name (the general NAME_REGEX forbids the
// camelCase token in `app.firstLaunchOfVersion`), so the rejection stays at the semantic gate
// with the stable reason code instead of a misleading `E_NAME_GRAMMAR`.

/** The reserved namespace prefix (`app.`). */
export const APP_EVENT_NAMESPACE_PREFIX = "app.";

/** The four documented automatic lifecycle events (#177). */
export const APP_EVENT_NAMES = [
  "app.launch",
  "app.foreground",
  "app.firstLaunchOfVersion",
  "app.update",
] as const;
export type AppEventName = (typeof APP_EVENT_NAMES)[number];

/**
 * Shape-level grammar for the reserved namespace: `app.` + lowercase letter + up to 63 chars
 * of `[a-zA-Za-z0-9_.]`. Shape-valid only — the semantic gate accepts only `APP_EVENT_NAMES`.
 */
export const APP_NAME_REGEX = /^app\.[a-z][a-zA-Za-z0-9_.]{0,63}$/;

/** The required param of `app.launch`. */
export const APP_LAUNCH_PARAM_KEY = "launch";
/** The allowed values of `app.launch`'s `launch` param. */
export const APP_LAUNCH_VALUES = ["cold", "warm"] as const;

/** The required param of `app.update`. */
export const APP_UPDATE_PARAM_KEY = "fromVersion";

/**
 * `app.update`'s `fromVersion` grammar: a coarse major.minor bucket (e.g. `2.3`) — never a raw
 * semver, no patch, no pre-release.
 */
export const APP_VERSION_BUCKET_REGEX = /^[0-9]+\.[0-9]+$/;

/** Per-event-name spec of a documented automatic event. */
export interface AppEventSpec {
  /** The required param key, or `null` when the event carries no params. */
  requiredParam: string | null;
  /** Whether a param value is valid for this event. */
  isValidValue: (value: string) => boolean;
}

/** The spec of a documented automatic lifecycle event, or `undefined` for any other name. */
export function appEventSpec(name: string): AppEventSpec | undefined {
  switch (name) {
    case "app.launch":
      return {
        requiredParam: APP_LAUNCH_PARAM_KEY,
        isValidValue: (value) => (APP_LAUNCH_VALUES as readonly string[]).includes(value),
      };
    case "app.update":
      return {
        requiredParam: APP_UPDATE_PARAM_KEY,
        isValidValue: (value) => APP_VERSION_BUCKET_REGEX.test(value),
      };
    case "app.foreground":
    case "app.firstLaunchOfVersion":
      return { requiredParam: null, isValidValue: () => true };
    default:
      return undefined;
  }
}

/**
 * Info-event value grammar: a boolean OR a short enum token — lowercase letter/digit,
 * then up to 31 chars of `[a-z0-9_.-]` (32 characters max, e.g. `dark`, `light`, `enabled`).
 * Free text or an over-length value is rejected with `E_INFO_VALUE`.
 */
export const INFO_VALUE_REGEX = /^[a-z0-9][a-z0-9_.-]{0,31}$/;

/**
 * Session id-like field names — a field whose key looks like an identifier of a
 * session (`sessionId`, `session_id`, `sessionID`, `sid`, `session_identifier`)
 * is NEVER accepted anywhere in a batch, in any mode. The validator rejects the
 * batch with `E_SESSION_ID_FIELD`; the wire schema itself stays closed to them.
 */
export const SESSION_ID_FIELD_REGEX = /^(session_id|sessionid|sid|session_identifier)$/i;

/** Opaque app id: `app_` prefix plus an 8-64 char opaque token. */
export const APP_ID_REGEX = /^app_[A-Za-z0-9_-]{8,64}$/;

/** Semver 2.0.0 with optional pre-release and build metadata. */
export const SEMVER_REGEX =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Coarse device platform; not a free-form string. */
export const LOCALE_REGEX = /^[a-z]{2,3}(?:-[A-Za-z]{2,4}){0,3}$/;

/** BCP 47-ish lowercase-prefix, e.g. `en`, `en-US`, `pt-BR`. */

/** App version grammar shared by context and sdk.version. */
export const SDK_VERSION_REGEX = SEMVER_REGEX;

/** Cohort hash grammar: 64 lowercase hex characters. */
export const COHORT_HASH_REGEX = /^[0-9a-f]{64}$/;

/** The envelope's `appId` is a tenant/app-level identifier — allowed by design. */
export const APP_ID_ALLOWED_IN_ENVELOPE = true as const;

// --- Handler-side result types -------------------------------------------------------------

/** Stable validation error codes. Tests pin fixtures to these exactly. */
export const VALIDATION_ERROR_CODES = [
  "E_BATCH_TOO_LARGE",
  "E_PARSE",
  "E_UNKNOWN_FIELD",
  "E_VERSION",
  "E_APP_ID",
  "E_ENV",
  "E_PRIVACY_MODE",
  "E_SDK",
  "E_CONTEXT",
  "E_TOO_MANY_EVENTS",
  "E_NO_EVENTS",
  "E_EVENTS_TYPE",
  "E_EVENT_TYPE",
  "E_NAME_GRAMMAR",
  "E_TS_PRECISION",
  "E_VALUE_REQUIRED",
  "E_UNIT",
  "E_COHORT_FIELD_IN_ZERO_ID",
  "E_TOO_MANY_PARAMS",
  "E_PARAM_KEY",
  "E_PARAM_VALUE",
  "E_COHORT_FIELD_FORMAT",
  "E_SESSION_ID_FIELD",
  "E_SESSION_SEQ",
  "E_SESSION_BUCKET",
  "E_FEATURE_GRAMMAR",
  "E_TOO_MANY_FEATURES",
  "E_INFO_VALUE",
  "E_RESERVED_NAME",
  "E_PII_REJECTED",
  "E_DURATION_VALUE",
  "E_WEB_DIM",
  "E_FLOW_GRAMMAR",
  "E_STEP_INDEX",
] as const;

export type ValidationErrorCode = (typeof VALIDATION_ERROR_CODES)[number];

export interface ValidationError {
  code: ValidationErrorCode;
  /** Fixed field label for the offending location (e.g. `events.2.params`) — never an arbitrary key. */
  path: string;
  /** Fixed, PII-free message — never a raw key or value. */
  message: string;
}

export interface ValidatedBatch {
  batch: BatchEnvelope;
}

export type ValidationResult =
  { ok: true; batch: BatchEnvelope } | { ok: false; errors: ValidationError[] };

// --- zod definitions (wire contract) ---------------------------------------------------------

/**
 * Integer bound shared by `ts`, `osMajor` and `sessionSeq`: non-negative, safe integer.
 * Declared once here so the shape, the JSON Schema and the runtime gate stay consistent.
 */
const SAFE_INT = () => z.int().nonnegative().max(MAX_SAFE_INTEGER);
const EVENT_TIMESTAMP = () => z.int().nonnegative().max(MAX_EVENT_TIMESTAMP_SECONDS);

const paramValueSchema = z.union([z.string().max(MAX_PARAM_VALUE_LENGTH), z.number(), z.boolean()]);

/**
 * Params: at most `MAX_PARAMS_PER_EVENT` entries; keys 1-32 chars, no leading/trailing space;
 * string values ≤ 100 chars. The shape (key/value grammar) is expressed in zod; the two
 * count- and hygiene-sensitive rules are pushed by a `.check()` so the COUNT and the KEY
 * errors stay distinct stable codes.
 */
const paramsSchema = z
  .record(z.string().min(1).max(MAX_PARAM_KEY_LENGTH), paramValueSchema)
  .check((ctx) => {
    const entries = Object.entries(ctx.value);
    if (entries.length > MAX_PARAMS_PER_EVENT) {
      ctx.issues.push({
        code: "custom",
        message: "PARAMS_TOO_MANY",
        path: [],
        input: undefined,
      });
    }
    for (const [key] of entries) {
      if (key !== key.trim()) {
        ctx.issues.push({
          code: "custom",
          message: "PARAM_KEY_UNTRIMMED",
          path: [],
          input: undefined,
        });
      }
    }
  });

const eventNameSchema = z.union(
  [
    z.string().regex(NAME_REGEX, { message: "event name must match grammar" }),
    z.string().regex(APP_NAME_REGEX, { message: "event name must match grammar" }),
  ],
  { message: "event name must match grammar" },
);

const eventCoreShape = {
  name: eventNameSchema,
  ts: EVENT_TIMESTAMP(),
  params: paramsSchema.optional(),
  cohortHash: z
    .string()
    .regex(COHORT_HASH_REGEX, { message: "cohortHash must be 64 lowercase hex characters" })
    .optional(),
  sessionSeq: SAFE_INT().optional(),
};

/**
 * Session event — an aggregate event emitted once per session at the end of a
 * volatile session (see docs/sdk/spec.md §Session tracking). The shape is a
 * closed strict object: it carries a coarse `ts`, the bucketed duration, the
 * bucketed view count, a deduplicated+capped list of feature names, and the
 * optional server-side cohort hash (same vocabulary as the other event types).
 * It carries NO session identifier, NO sequence number, and NO raw duration or
 * count — only the documented bucket names.
 */
const sessionEventSchema = z.strictObject({
  type: z.literal("session"),
  ts: EVENT_TIMESTAMP(),
  durationBucket: z.enum(DURATION_BUCKET_VALUES, {
    message: `durationBucket must be one of: ${DURATION_BUCKET_VALUES.join(", ")}`,
  }),
  viewsBucket: z.enum(VIEWS_BUCKET_VALUES, {
    message: `viewsBucket must be one of: ${VIEWS_BUCKET_VALUES.join(", ")}`,
  }),
  features: z
    .array(z.string().regex(NAME_REGEX, { message: "feature name must match grammar" }))
    .max(MAX_FEATURES_PER_SESSION)
    .optional(),
  entryPage: z.string().max(512).regex(WEB_PATH_REGEX).optional(),
  exitPage: z.string().max(512).regex(WEB_PATH_REGEX).optional(),
  cohortHash: z
    .string()
    .regex(COHORT_HASH_REGEX, { message: "cohortHash must be 64 lowercase hex characters" })
    .optional(),
});

/**
 * Info event — a configuration-state count (`info(name, value)`), an aggregate event emitted
 * at most once per session per name by the SDK (see docs/sdk/spec.md §Info events and
 * docs/privacy/spec.md §4c). The shape is a closed strict object: a coarse `ts` (multiple of 60
 * in `zero_id`), the event-name grammar for `name`, and a `value` that is either a boolean or a
 * short enum token (`INFO_VALUE_REGEX`). The server stores aggregate counts only — no raw
 * per-event data, no per-session rows.
 */
const infoEventSchema = z.strictObject({
  type: z.literal("info"),
  name: eventNameSchema,
  value: z.union(
    [
      z.boolean(),
      z.string().regex(INFO_VALUE_REGEX, {
        message: `value must be a boolean or match ^[a-z0-9][a-z0-9_.-]{0,31}$`,
      }),
    ],
    { message: "value must be a boolean or a short enum token" },
  ),
  ts: EVENT_TIMESTAMP(),
  cohortHash: z
    .string()
    .regex(COHORT_HASH_REGEX, { message: "cohortHash must be 64 lowercase hex characters" })
    .optional(),
});

/**
 * Transition event — an aggregate-only stage→stage edge inside one named flow
 * (e.g. `home` → `lobby`). Valid in BOTH Zero-ID and cohort modes; in Zero-ID
 * it carries no `cohortHash` or `sessionSeq` (it is aggregate-only by design).
 * Carries a bounded, scrubbed `flow`, `from`/`to` stage names, an optional
 * `stepIndex`, at most `MAX_TRANSITION_PARAMS` low-cardinality params, and the
 * minute-coarse `ts`. Never per-event — the rollup aggregates edges into daily
 * counts (see docs/privacy/spec.md §3.5).
 */
const transitionEventSchema = z.strictObject({
  type: z.literal("transition"),
  ts: EVENT_TIMESTAMP(),
  flow: z.string().min(1).max(48).regex(FLOW_NAME_REGEX, {
    message: "flow must match the flow namespace grammar (^[a-z][a-z0-9_-]{0,47}$)",
  }),
  from: z.string().regex(STAGE_NAME_REGEX, {
    message: "from must match the stage-name grammar (^[a-z][a-z0-9_.]{0,63}$)",
  }),
  to: z.string().regex(STAGE_NAME_REGEX, {
    message: "to must match the stage-name grammar (^[a-z][a-z0-9_.]{0,63}$)",
  }),
  stepIndex: z.int().min(1).max(MAX_STEP_INDEX).optional(),
  params: z
    .record(z.string().min(1).max(MAX_PARAM_KEY_LENGTH), paramValueSchema)
    .check((ctx) => {
      const entries = Object.entries(ctx.value);
      if (entries.length > MAX_TRANSITION_PARAMS) {
        ctx.issues.push({
          code: "custom",
          message: "TRANSITION_PARAMS_TOO_MANY",
          path: [],
          input: undefined,
        });
      }
      for (const [key] of entries) {
        if (key !== key.trim()) {
          ctx.issues.push({
            code: "custom",
            message: "TRANSITION_PARAM_KEY_UNTRIMMED",
            path: [],
            input: undefined,
          });
        }
      }
    })
    .optional(),
  cohortHash: z
    .string()
    .regex(COHORT_HASH_REGEX, { message: "cohortHash must be 64 lowercase hex characters" })
    .optional(),
});

/** Event schema resolvable via JSON Schema; the `.refine()` guards are enforced by `validateBatch`. */
export const eventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("view"), ...eventCoreShape, web: webPageSchema.optional() }),
  z.strictObject({ type: z.literal("feature"), ...eventCoreShape }),
  z.strictObject({ type: z.literal("event"), ...eventCoreShape }),
  z.strictObject({
    type: z.literal("value"),
    ...eventCoreShape,
    value: z.number().optional(),
    unit: z.string().max(MAX_UNIT_LENGTH).optional(),
    durationBucket: z.enum(DURATION_HISTOGRAM_BUCKETS).optional(),
  }),
  z.strictObject({
    type: z.literal("error"),
    domain: z.string().regex(/^[a-z][a-z0-9_.-]{0,31}$/),
    name: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
    code: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,31}$/),
    ts: EVENT_TIMESTAMP(),
  }),
  sessionEventSchema,
  infoEventSchema,
  transitionEventSchema,
]);

export type EventV1 = z.infer<typeof eventSchema>;
export type WebPageV1 = z.infer<typeof webPageSchema>;
export type SessionEventV1 = Extract<EventV1, { type: "session" }>;
export type InfoEventV1 = Extract<EventV1, { type: "info" }>;
export type ErrorEventV1 = Extract<EventV1, { type: "error" }>;
export type TransitionEventV1 = Extract<EventV1, { type: "transition" }>;

/** Narrowing guard for the session event variant (session events are aggregate-only). */
export function isSessionEvent(event: EventV1): event is SessionEventV1 {
  return event.type === "session";
}

/** Narrowing guard for the info event variant (info events are aggregate-only). */
export function isInfoEvent(event: EventV1): event is InfoEventV1 {
  return event.type === "info";
}

/** Narrowing guard for aggregate diagnostic error events. */
export function isErrorEvent(event: EventV1): event is ErrorEventV1 {
  return event.type === "error";
}

/** Narrowing guard for aggregate transition events (Sankey flow edges). */
export function isTransitionEvent(event: EventV1): event is TransitionEventV1 {
  return event.type === "transition";
}

/** A value event is diagnostic when it carries a pre-bucket or duration unit. */
export function isDurationValueEvent(event: EventV1): event is Extract<EventV1, { type: "value" }> {
  return (
    event.type === "value" &&
    (event.durationBucket !== undefined || isDurationValueUnit(event.unit))
  );
}

export const contextSchema = z.strictObject({
  platform: z.enum(PLATFORM_VALUES),
  osMajor: SAFE_INT(),
  deviceClass: z.enum(DEVICE_CLASS_VALUES),
  appVersion: z.string().regex(SEMVER_REGEX, { message: "appVersion must be a semver string" }),
  locale: z
    .string()
    .regex(LOCALE_REGEX, { message: "locale must be a BCP 47 language or language-region tag" }),
});

export type ContextV1 = z.infer<typeof contextSchema>;

export const sdkSchema = z.strictObject({
  name: z.string().min(1).max(64),
  version: z.string().regex(SDK_VERSION_REGEX, { message: "sdk version must be a semver string" }),
});

export type SdkV1 = z.infer<typeof sdkSchema>;

export const batchV1Schema = z.strictObject({
  v: z.literal(1),
  appId: z.string().regex(APP_ID_REGEX, { message: "appId must match app_ prefix and token" }),
  test: z.literal(true).optional(),
  env: z.enum(ENV_VALUES),
  sdk: sdkSchema,
  privacyMode: z.enum(PRIVACY_MODE_WIRE_VALUES),
  context: contextSchema,
  // `min(1)` and `max(MAX_EVENTS_PER_BATCH)` are expressed in zod so the JSON Schema
  // and the runtime gate agree; semantically they are also reported with stable codes.
  events: z.array(eventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
});

export type BatchEnvelope = z.infer<typeof batchV1Schema>;
const batchEnvelopeSchema = batchV1Schema.omit({ events: true });

// --- ALLOWED_FIELDS: derived from the zod schema (source of truth) --------------------------

/**
 * Every field that appears in the wire schema, as a flat dotted path, derived from the zod
 * schema itself. `docs/privacy/spec.md`'s field table must list exactly these values — enforced
 * by a test that walks the same derivation.
 */
export function deriveAllowedFields(): string[] {
  const out = new Set<string>();
  walkShape(batchV1Schema, "", out);
  return [...out].sort();
}

export const ALLOWED_FIELDS: readonly string[] = deriveAllowedFields();

function walkShape(schema: z.ZodType, prefix: string, out: Set<string>): void {
  const def = schema._zod?.def as
    | {
        type: string;
        shape?: Record<string, z.ZodType>;
        element?: z.ZodType;
        options?: z.ZodType[];
      }
    | undefined;
  if (!def) return;
  if (def.type === "object" && def.shape) {
    for (const [key, sub] of Object.entries(def.shape)) {
      const subDef = sub._zod?.def as
        { type: string; shape?: Record<string, z.ZodType>; element?: z.ZodType } | undefined;
      if (subDef?.type === "array" && subDef.element) {
        // `events` — a discriminated-union array; flatten `events[].<field>`.
        const elementDef = subDef.element._zod?.def as
          { type: string; options?: z.ZodType[]; shape?: Record<string, z.ZodType> } | undefined;
        if (elementDef?.type === "union" && elementDef.options) {
          for (const option of elementDef.options) {
            const optionShape =
              (option._zod?.def as { shape?: Record<string, z.ZodType> })?.shape ?? {};
            for (const optionKey of Object.keys(optionShape)) {
              out.add(`events[].${optionKey}`);
            }
          }
          continue;
        }
        if (elementDef?.type === "object" && elementDef.shape) {
          for (const optionKey of Object.keys(elementDef.shape)) {
            out.add(`events[].${optionKey}`);
          }
          continue;
        }
        out.add(`events[]`);
        continue;
      }
      if (subDef?.type === "object" && subDef.shape) {
        // Nested object (sdk, context): recurse with the dotted prefix.
        walkShape(sub, prefix ? `${prefix}.${key}` : key, out);
        continue;
      }
      out.add(prefix ? `${prefix}.${key}` : key);
    }
    return;
  }
  if (prefix) out.add(prefix);
}

/**
 * Exports the fixtures directory so SDK test suites can reuse the same golden fixtures.
 *
 * Lazily computed: this module is bundled into Workers, where a top-level `new URL(...)`
 * referencing `fixtures/` can fail at module load time (workerd normalizes `import.meta.url`).
 * Callers in Node test contexts should use this function, not import a static path.
 */
export function getFixturesDir(): URL {
  return new URL("../fixtures/", import.meta.url);
}

// --- Runtime validator ---------------------------------------------------------------------

const encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}

/**
 * Validate a batch. Accepts a raw JSON string or an already-parsed value.
 *
 * Errors accumulate so callers can report every violation at once; the stable reason codes are
 * part of the wire contract (see `VALIDATION_ERROR_CODES`). Diagnostics use FIXED field labels
 * (never an arbitrary key or value) so validation output cannot leak PII into logs.
 *
 * Order of enforcement (the first failure short-circuits):
 *   1. UTF-8 byte cap (BEFORE parsing — an oversized body is rejected even if it parses)
 *   2. JSON parse (for raw strings)
 *   3. The shared zod schema (shape + limits — the same schema that generates the JSON Schema)
 *   4. Semantic per-mode rules (cannot live in the JSON Schema): Zero-ID coarse timestamps,
 *      `cohortHash`/`sessionSeq` forbidden in Zero-ID, `cohortHash` REQUIRED in cohort mode,
 *      and the reserved `app.*` namespace for the documented automatic lifecycle events (#177).
 */
export function validateBatch(input: unknown): ValidationResult {
  // 1. Byte cap, before any parsing.
  const rawJson =
    typeof input === "string" ? input : input === undefined ? "" : JSON.stringify(input);
  if (utf8ByteLength(rawJson) > MAX_BATCH_BYTES) {
    return {
      ok: false,
      errors: [
        {
          code: "E_BATCH_TOO_LARGE",
          path: "",
          message: `batch exceeds ${MAX_BATCH_BYTES} bytes`,
        },
      ],
    };
  }

  let raw: unknown = input;
  // 2. Parse raw strings.
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      return {
        ok: false,
        errors: [{ code: "E_PARSE", path: "", message: "batch is not valid JSON" }],
      };
    }
  }

  // 3. Shared zod schema — same shape the JSON Schema is generated from.
  const parsed = batchV1Schema.safeParse(raw);
  if (!parsed.success) {
    const rawEvents =
      raw !== null && typeof raw === "object" && Array.isArray((raw as { events?: unknown }).events)
        ? (raw as { events: unknown[] }).events
        : [];
    const errors = mapZodIssues(parsed.error.issues, rawEvents);
    // Validate semantics for structurally valid events even when a sibling has
    // a shape error. The full-envelope parse short-circuits semantic checks
    // when any event is malformed, which would otherwise let valid siblings
    // bypass mode and reserved-name rules during partial acceptance.
    const rawEnvelope =
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "events"))
        : raw;
    const envelope = batchEnvelopeSchema.safeParse(rawEnvelope);
    if (envelope.success && rawEvents.length > 0 && rawEvents.length <= MAX_EVENTS_PER_BATCH) {
      const validEvents: EventV1[] = [];
      const validIndexes: number[] = [];
      rawEvents.forEach((candidate, index) => {
        const event = eventSchema.safeParse(candidate);
        if (event.success) {
          validEvents.push(event.data);
          validIndexes.push(index);
        }
      });
      const partialBatch: BatchEnvelope = { ...envelope.data, events: validEvents };
      errors.push(
        ...validateAppEventNamespace(partialBatch, validIndexes),
        ...validateModeSemantics(partialBatch, validIndexes),
      );
    }
    if (errors.length === 0) {
      errors.push({ code: "E_PARSE", path: "", message: "batch is not a valid batch" });
    }
    return { ok: false, errors };
  }

  // 4. Semantic rules: the reserved `app.*` namespace, then the per-mode rules.
  const batch = parsed.data;
  const semantic = [...validateAppEventNamespace(batch), ...validateModeSemantics(batch)];
  if (semantic.length > 0) return { ok: false, errors: semantic };

  return { ok: true, batch };
}

/**
 * Map zod issues onto the stable reason codes. The path/message are fixed, PII-free labels — an
 * unknown field's arbitrary key never appears in a diagnostic.
 */
function mapZodIssues(issues: z.ZodIssue[], rawEvents: unknown[] = []): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const issue of issues) {
    const path: PropertyKey[] = issue.path ?? [];
    const rawEvent =
      typeof path[1] === "number"
        ? (rawEvents[path[1]] as Record<string, unknown> | undefined)
        : undefined;
    const code = codeFor(path, issue, rawEvent);
    errors.push({ code, path: fixedLabel(path), message: messageFor(code) });
  }
  return errors;
}

function codeFor(
  path: PropertyKey[],
  issue: z.ZodIssue,
  rawEvent?: Record<string, unknown>,
): ValidationErrorCode {
  const head = path[0];
  if (head === "v") return "E_VERSION";
  if (head === "appId") return "E_APP_ID";
  if (head === "env") return "E_ENV";
  if (head === "privacyMode") return "E_PRIVACY_MODE";
  if (head === "sdk") return "E_SDK";
  if (head === "context") return "E_CONTEXT";
  if (head === "events") {
    if (path.length <= 1) {
      // The events array itself.
      if (issue.code === "too_small") return "E_NO_EVENTS";
      if (issue.code === "too_big") return "E_TOO_MANY_EVENTS";
      return "E_EVENTS_TYPE";
    }
    if (path.length === 2) {
      // The event object itself: wrong shape (not an object/union member) or unknown key.
      if (issue.code === "unrecognized_keys") {
        const keys = (issue as { keys?: string[] }).keys ?? [];
        if (rawEvent?.["type"] === "error") return "E_PII_REJECTED";
        // Session id-like fields are rejected with their own stable code, in any mode.
        if (keys.some((k) => SESSION_ID_FIELD_REGEX.test(k))) return "E_SESSION_ID_FIELD";
        // sessionSeq on an aggregate event (session/info) is rejected — those events carry no sequence numbers.
        const aggregate =
          rawEvent?.["type"] === "session" ||
          rawEvent?.["type"] === "info" ||
          rawEvent?.["type"] === "transition";
        if (aggregate && keys.some((k) => k === "sessionSeq" || k === "session_seq")) {
          return "E_SESSION_SEQ";
        }
        return "E_UNKNOWN_FIELD";
      }
      return "E_EVENT_TYPE";
    }
    const field = path[2];
    if (field === "type") return "E_EVENT_TYPE";
    if (rawEvent?.["type"] === "transition") {
      if (field === "flow" || field === "from" || field === "to") return "E_FLOW_GRAMMAR";
      if (field === "stepIndex") return "E_STEP_INDEX";
    }
    if (field === "name") return "E_NAME_GRAMMAR";
    if (field === "ts") return "E_TS_PRECISION";
    if (field === "value") {
      return rawEvent?.["type"] === "info" ? "E_INFO_VALUE" : "E_VALUE_REQUIRED";
    }
    if (field === "unit") return "E_UNIT";
    if (field === "durationBucket" && rawEvent?.["type"] === "value") {
      return "E_DURATION_VALUE";
    }
    if (
      rawEvent?.["type"] === "error" &&
      (field === "domain" || field === "name" || field === "code")
    ) {
      return "E_PII_REJECTED";
    }
    if (field === "cohortHash" || field === "sessionSeq") return "E_COHORT_FIELD_FORMAT";
    if (field === "durationBucket" || field === "viewsBucket") return "E_SESSION_BUCKET";
    if (field === "web" || field === "entryPage" || field === "exitPage") return "E_WEB_DIM";
    if (field === "features") {
      // path[3] defined → a specific feature name (grammar); otherwise the array itself (count).
      if (path.length >= 4) {
        return "E_FEATURE_GRAMMAR";
      }
      if (issue.code === "too_big") return "E_TOO_MANY_FEATURES";
      return "E_FEATURE_GRAMMAR";
    }
    if (field === "params") {
      // path[3] defined → a specific param key: shape/value error for that key.
      if (path.length >= 4) {
        if (issue.code === "invalid_key") return "E_PARAM_KEY";
        return "E_PARAM_VALUE";
      }
      // path[3] undefined → the record-level .check() issues.
      if (issue.code === "invalid_key") return "E_PARAM_KEY";
      if (issue.message === "PARAMS_TOO_MANY" || issue.message === "TRANSITION_PARAMS_TOO_MANY") {
        return "E_TOO_MANY_PARAMS";
      }
      return "E_PARAM_KEY";
    }
    // Unknown event-level member → treated as an unknown field.
    if (issue.code === "unrecognized_keys") return "E_UNKNOWN_FIELD";
    return "E_EVENT_TYPE";
  }
  if (issue.code === "unrecognized_keys") return "E_UNKNOWN_FIELD";
  return "E_PARSE";
}

/** Fixed label of the offending location — never a raw key. */
function fixedLabel(path: PropertyKey[]): string {
  const head = path[0];
  if (head === "events") {
    const index = path[1];
    const field = path[2];
    if (typeof index === "number" && typeof field === "string" && field === "params") {
      return `events.${index}.params`;
    }
    if (typeof index === "number" && field === undefined) {
      // The event object itself (e.g. an unknown key): the fixed per-event label.
      return `events.${index}`;
    }
    if (typeof index === "number" && typeof field === "string") {
      if (field === "features" && path[3] === undefined) return `events.${index}.features`;
      if (field === "features") return `events.${index}.features`;
      return `events.${index}.${field}`;
    }
    return "events";
  }
  if (head === "sdk" || head === "context") return head; // never a nested arbitrary key
  if (typeof head === "string") return head;
  return "";
}

/** Fixed, PII-free message for a code — never a raw key or value. */
function messageFor(code: ValidationErrorCode): string {
  const messageByCode: Record<ValidationErrorCode, string> = {
    E_BATCH_TOO_LARGE: `batch exceeds ${MAX_BATCH_BYTES} bytes`,
    E_PARSE: "batch is not a valid batch",
    E_UNKNOWN_FIELD: "unknown field (the wire schema is closed)",
    E_VERSION: "v must be the literal 1",
    E_APP_ID: "appId must match ^app_[A-Za-z0-9_-]{8,64}$",
    E_ENV: `env must be one of: ${ENV_VALUES.join(", ")}`,
    E_PRIVACY_MODE: 'privacyMode must be "zero_id" or "cohort"',
    E_SDK: "sdk.name must be 1-64 non-empty characters and sdk.version must be semver",
    E_CONTEXT: "context must contain a valid platform, osMajor, deviceClass, appVersion and locale",
    E_TOO_MANY_EVENTS: `events exceeds the limit of ${MAX_EVENTS_PER_BATCH} per batch`,
    E_NO_EVENTS: "events must contain at least 1 event",
    E_EVENTS_TYPE: "events must be an array",
    E_EVENT_TYPE: `type must be one of: ${EVENT_TYPES.join(", ")}`,
    E_NAME_GRAMMAR: "name must match ^[a-z][a-z0-9_.]{0,63}$ (max 64 characters)",
    E_TS_PRECISION: "ts must be a unix-second integer >= 0",
    E_VALUE_REQUIRED: "value events must carry a numeric value",
    E_UNIT: `unit must be a string of at most ${MAX_UNIT_LENGTH} characters`,
    E_COHORT_FIELD_IN_ZERO_ID: "cohortHash/sessionSeq are only valid in cohort mode",
    E_COHORT_FIELD_FORMAT:
      "cohortHash must be 64 lowercase hex characters; sessionSeq must be an integer >= 0",
    E_TOO_MANY_PARAMS: `params exceeds the limit of ${MAX_PARAMS_PER_EVENT} per event`,
    E_PARAM_KEY: `param key is invalid (1-${MAX_PARAM_KEY_LENGTH} chars, no leading/trailing space)`,
    E_PARAM_VALUE: `param value is invalid (string ≤ ${MAX_PARAM_VALUE_LENGTH} chars, finite number or boolean)`,
    E_SESSION_ID_FIELD:
      "session identifiers are not allowed (sessionId, session_id, sid, session_identifier)",
    E_SESSION_SEQ:
      "aggregate events carry no sequence numbers (sessionSeq is not allowed on a session/info/transition event)",
    E_SESSION_BUCKET: `durationBucket must be one of: ${DURATION_BUCKET_VALUES.join(", ")} — viewsBucket must be one of: ${VIEWS_BUCKET_VALUES.join(", ")}`,
    E_FEATURE_GRAMMAR: "each feature name must match ^[a-z][a-z0-9_.]{0,63}$ (max 64 characters)",
    E_TOO_MANY_FEATURES: `features exceeds the limit of ${MAX_FEATURES_PER_SESSION} per session`,
    E_INFO_VALUE: `info value must be a boolean or match ^[a-z0-9][a-z0-9_.-]{0,31}$ (max 32 characters)`,
    E_RESERVED_NAME:
      'app.* names are reserved for the documented automatic lifecycle events (type "event": app.launch, app.foreground, app.firstLaunchOfVersion, app.update) with their documented params',
    E_PII_REJECTED: "diagnostic error fields are limited to domain, name and code",
    E_DURATION_VALUE: "duration values must be non-negative and use a supported duration unit",
    E_WEB_DIM: "web dimensions must contain only normalized, privacy-safe values",
    E_FLOW_GRAMMAR:
      "flow/from/to must match the bounded grammar (flow: ^[a-z][a-z0-9_-]{0,47}$, stage: ^[a-z][a-z0-9_.]{0,63}$)",
    E_STEP_INDEX: "stepIndex must be an integer from 1 to 20",
  };
  return messageByCode[code];
}

/**
 * The reserved `app.*` namespace (#177). Every error is per-event splittable — the batch
 * continues with the remaining events. The four documented names are accepted on `type:
 * "event"` events only; any other `app.*` name, any documented name on any other event type,
 * and any documented name with extra/invalid params all reject with `E_RESERVED_NAME`.
 */
export function validateAppEventNamespace(
  batch: BatchEnvelope,
  sourceIndexes: readonly number[] = batch.events.map((_event, index) => index),
): ValidationError[] {
  const errors: ValidationError[] = [];
  batch.events.forEach((event, position) => {
    const index = sourceIndexes[position]!;
    const prefix = `events.${index}`;
    const rawName = (event as { name?: unknown }).name;
    if (typeof rawName !== "string" || !rawName.startsWith(APP_EVENT_NAMESPACE_PREFIX)) return;
    const spec = appEventSpec(rawName);
    const reject = (message: string) => {
      errors.push({ code: "E_RESERVED_NAME", path: `${prefix}.name`, message });
    };
    if (!spec) {
      reject(
        "app.* names are reserved: only app.launch, app.foreground, app.firstLaunchOfVersion and app.update are accepted",
      );
      return;
    }
    if (event.type !== "event") {
      reject('app.* names are reserved for the automatic lifecycle events (type "event")');
      return;
    }
    const params = (event as { params?: Record<string, unknown> }).params ?? {};
    for (const key of Object.keys(params)) {
      if (spec.requiredParam === null || key !== spec.requiredParam) {
        reject(
          spec.requiredParam === null
            ? "app.foreground and app.firstLaunchOfVersion carry no params"
            : `app.${rawName.slice(APP_EVENT_NAMESPACE_PREFIX.length)} accepts only its documented param (${spec.requiredParam})`,
        );
        return;
      }
    }
    if (spec.requiredParam !== null) {
      const value = params[spec.requiredParam];
      if (typeof value !== "string" || !spec.isValidValue(value)) {
        reject(
          spec.requiredParam === APP_LAUNCH_PARAM_KEY
            ? 'app.launch requires a "launch" param ("cold" or "warm")'
            : 'app.update requires a "fromVersion" param ("major.minor", e.g. "2.3")',
        );
        return;
      }
    }
  });
  return errors;
}

/** Semantic per-mode rules that cannot live in the JSON Schema validator. */
function validateModeSemantics(
  batch: BatchEnvelope,
  sourceIndexes: readonly number[] = batch.events.map((_event, index) => index),
): ValidationError[] {
  const errors: ValidationError[] = [];
  const cohortMode = batch.privacyMode === "cohort";

  batch.events.forEach((event, position) => {
    const index = sourceIndexes[position]!;
    const prefix = `events.${index}`;
    const session = isSessionEvent(event);
    const info = isInfoEvent(event);
    const transition = isTransitionEvent(event);
    if (session && (event.entryPage === undefined) !== (event.exitPage === undefined)) {
      errors.push({
        code: "E_WEB_DIM",
        path: `${prefix}.entryPage`,
        message: messageFor("E_WEB_DIM"),
      });
    }
    if (event.type === "value") {
      if (event.durationBucket !== undefined) {
        if (event.value !== undefined || event.unit !== undefined) {
          errors.push({
            code: "E_DURATION_VALUE",
            path: `${prefix}.durationBucket`,
            message: messageFor("E_DURATION_VALUE"),
          });
        }
      } else if (event.value === undefined) {
        errors.push({
          code: "E_VALUE_REQUIRED",
          path: `${prefix}.value`,
          message: messageFor("E_VALUE_REQUIRED"),
        });
      } else if (isDurationValueUnit(event.unit) && event.value < 0) {
        errors.push({
          code: "E_DURATION_VALUE",
          path: `${prefix}.value`,
          message: messageFor("E_DURATION_VALUE"),
        });
      }
    }
    if (!cohortMode) {
      if ("cohortHash" in event && event.cohortHash !== undefined) {
        errors.push({
          code: "E_COHORT_FIELD_IN_ZERO_ID",
          path: `${prefix}.cohortHash`,
          message: "cohortHash is only valid in cohort mode",
        });
      }
      if (
        !session &&
        !info &&
        !transition &&
        "sessionSeq" in event &&
        event.sessionSeq !== undefined
      ) {
        errors.push({
          code: "E_COHORT_FIELD_IN_ZERO_ID",
          path: `${prefix}.sessionSeq`,
          message: "sessionSeq is only valid in cohort mode",
        });
      }
      // Coarse timestamps in Zero-ID mode.
      if (event.ts % 60 !== 0) {
        errors.push({
          code: "E_TS_PRECISION",
          path: `${prefix}.ts`,
          message: "zero_id batches require ts to be a multiple of 60 seconds",
        });
      }
    } else {
      // Cohort mode: cohortHash REQUIRED on every event — events without one cannot be counted.
      if (!isErrorEvent(event) && event.cohortHash === undefined) {
        errors.push({
          code: "E_COHORT_FIELD_FORMAT",
          path: `${prefix}.cohortHash`,
          message: "cohortHash is required in cohort mode",
        });
      }
    }
  });

  return errors;
}
