/**
 * Synchronous view of Bedrock application-inference-profile resolutions.
 *
 * An application inference profile ARN
 * (`arn:aws:bedrock:<region>:<account>:application-inference-profile/<id>`)
 * names no model, so every registry lookup keyed on the model string misses
 * it, and per-model request rules (thinking type, temperature, forced
 * tool_choice, effort, betas) fall back to defaults that can 400 on the model
 * actually behind the profile. Resolving the profile is a network call
 * (GetInferenceProfile, cached in bedrock.ts); the registry lookups are
 * synchronous. This map bridges the two: bedrock.ts records each successful
 * resolution here, and getCanonicalName consults it.
 *
 * Leaf module on purpose: model.ts and betas.ts read it, bedrock.ts writes
 * it, and none of them may import each other through it.
 */
const backingModels = new Map<string, string>()

export function isApplicationInferenceProfile(model: string): boolean {
  return model.includes('application-inference-profile')
}

/**
 * The profile ID as sent on the wire: a `[1m]`/`[2m]` context tag is ours,
 * not part of the ARN (same rule as normalizeModelStringForAPI, restated
 * here so this module stays a leaf). Tagged and untagged spellings of one
 * profile share one entry.
 */
export function inferenceProfileKey(model: string): string {
  return model.replace(/\[(1|2)m\]/gi, '')
}

export function recordInferenceProfileBackingModel(
  profile: string,
  backingModel: string,
): void {
  backingModels.set(inferenceProfileKey(profile), backingModel)
}

/** Test hook, reached through resetInferenceProfileLookupsForTesting. */
export function clearInferenceProfileBackingModels(): void {
  backingModels.clear()
}

/**
 * The backing model for an application inference profile, if one has been
 * resolved in this process. Undefined for anything else, and for a profile
 * whose lookup has not run or failed; callers then keep their behaviour for an
 * unresolved model string.
 */
export function getResolvedInferenceProfileBackingModel(
  model: string,
): string | undefined {
  return isApplicationInferenceProfile(model)
    ? backingModels.get(inferenceProfileKey(model))
    : undefined
}

/**
 * Cache key for a memo keyed by model string whose answer depends on the
 * resolved model. Without it, a memo filled before the profile resolved would
 * keep serving the unresolved answer for the rest of the process.
 */
export function modelMemoKey(model: string): string {
  const backing = getResolvedInferenceProfileBackingModel(model)
  return backing ? `${model}\u0000${backing}` : model
}
