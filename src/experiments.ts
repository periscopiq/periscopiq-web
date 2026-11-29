import { event } from "./index.js";

const MAX_ASSIGNMENTS = 1_000;
const assignments = new Map<string, { signature: string; variant: string }>();

function validateAssignment(
  experimentKey: string,
  variants: readonly string[],
  weights: readonly number[],
): void {
  if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(experimentKey)) throw new TypeError("invalid experimentKey");
  validateVariants(variants, weights);
}

function validateVariants(variants: readonly string[], weights: readonly number[]): void {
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
  if (!Number.isFinite(weights.reduce((sum, weight) => sum + weight, 0))) {
    throw new TypeError("invalid variant weights");
  }
}

export function chooseWeightedVariant(
  sample: number,
  variants: readonly string[],
  weights: readonly number[],
): string {
  if (!Number.isFinite(sample) || sample < 0 || sample > 1) {
    throw new RangeError("sample must be between 0 and 1");
  }
  validateVariants(variants, weights);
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
  if (assignments.size >= MAX_ASSIGNMENTS) {
    throw new RangeError("too many experiment assignments");
  }
  const selected = chooseWeightedVariant(Math.random(), variants, weights);
  event("experiment.exposure", { params: { experiment: experimentKey, variant: selected } });
  assignments.set(experimentKey, { signature, variant: selected });
  return selected;
}
