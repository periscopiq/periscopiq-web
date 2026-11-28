import { event } from "./index.js";

type Variant = { name: string; weight: number };
const assignments = new Map<string, { signature: string; variant: string }>();

function validateAssignment(
  experimentKey: string,
  variants: readonly string[],
  weights: readonly number[],
): void {
  if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(experimentKey)) throw new TypeError("invalid experimentKey");
  if (variants.length < 2 || variants.length > 10 || variants.length !== weights.length) {
    throw new TypeError("invalid variants");
  }
  const names = new Set<string>();
  for (const [index, name] of variants.entries()) {
    if (!/^[a-z][a-z0-9_.]{0,63}$/.test(name) || names.has(name)) {
      throw new TypeError("invalid variant name");
    }
    if (!Number.isFinite(weights[index]) || weights[index]! <= 0) {
      throw new TypeError("invalid variant weight");
    }
    names.add(name);
  }
}

export function chooseWeightedVariant(
  sample: number,
  variants: readonly string[],
  weights: readonly number[],
): string {
  let threshold = sample * weights.reduce((sum, weight) => sum + weight, 0);
  for (const [index, name] of variants.entries()) {
    threshold -= weights[index]!;
    if (threshold < 0) return name;
  }
  return variants[variants.length - 1]!;
}

/** Assign one Zero-ID launch and emit its first exposure in memory. */
export function variant(
  experimentKey: string,
  variants: readonly string[],
  weights: readonly number[],
): string {
  validateAssignment(experimentKey, variants, weights);
  const signature = JSON.stringify([variants, weights]);
  const existing = assignments.get(experimentKey);
  if (existing !== undefined) {
    if (existing.signature !== signature) throw new TypeError("variant configuration changed");
    return existing.variant;
  }
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  const selected = chooseWeightedVariant(random[0]! / 2 ** 32, variants, weights);
  event("experiment.exposure", { params: { experiment: experimentKey, variant: selected } });
  assignments.set(experimentKey, { signature, variant: selected });
  return selected;
}

function chooseCohortWeightedVariant(sample: number, variants: readonly Variant[]): string {
  const total = variants.reduce((sum, item) => sum + item.weight, 0);
  let threshold = sample * total;
  for (const item of variants) {
    threshold -= item.weight;
    if (threshold < 0) return item.name;
  }
  const last = variants.at(-1);
  if (last === undefined) throw new RangeError("variants are required");
  return last.name;
}

function validate(experimentKey: string, variants: readonly Variant[]): void {
  if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(experimentKey)) throw new TypeError("invalid experimentKey");
  if (variants.length < 2 || variants.length > 10) throw new TypeError("invalid variants");
  const names = new Set<string>();
  for (const { name, weight } of variants) {
    if (!/^[a-z][a-z0-9_.]{0,63}$/.test(name) || names.has(name)) {
      throw new TypeError("invalid variant name");
    }
    if (!Number.isFinite(weight) || weight <= 0) throw new TypeError("invalid variant weight");
    names.add(name);
  }
}

function bytesFromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/** Deterministic Cohort assignment primitive shared by the cross-SDK vectors. */
export async function assignCohortVariant(
  clientCohortHash: string,
  experimentKey: string,
  variants: readonly Variant[],
): Promise<string> {
  validate(experimentKey, variants);
  if (!/^[0-9a-f]{64}$/.test(clientCohortHash)) throw new TypeError("invalid clientCohortHash");
  const keyBytes = new ArrayBuffer(32);
  new Uint8Array(keyBytes).set(bytesFromHex(clientCohortHash));
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(experimentKey)),
  );
  const sample =
    new DataView(digest.buffer, digest.byteOffset, digest.byteLength).getUint32(0, false) / 2 ** 32;
  return chooseCohortWeightedVariant(sample, variants);
}
