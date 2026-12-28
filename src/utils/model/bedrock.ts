import memoize from 'lodash-es/memoize.js'
import { refreshAndGetAwsCredentials } from '../auth.js'
import { getAWSRegion, isEnvTruthy } from '../envUtils.js'
import { logError } from '../log.js'
import { getAWSClientProxyConfig } from '../proxy.js'
import {
  clearInferenceProfileBackingModels,
  inferenceProfileKey,
  isApplicationInferenceProfile,
  recordInferenceProfileBackingModel,
} from './inferenceProfileBacking.js'
import { type APIProvider, getAPIProvider } from './providers.js'

export const getBedrockInferenceProfiles = memoize(async function (): Promise<
  string[]
> {
  const [client, { ListInferenceProfilesCommand }] = await Promise.all([
    createBedrockClient(),
    import('@aws-sdk/client-bedrock'),
  ])
  const allProfiles = []
  let nextToken: string | undefined

  try {
    do {
      const command = new ListInferenceProfilesCommand({
        ...(nextToken && { nextToken }),
        typeEquals: 'SYSTEM_DEFINED',
      })
      const response = await client.send(command)

      if (response.inferenceProfileSummaries) {
        allProfiles.push(...response.inferenceProfileSummaries)
      }

      nextToken = response.nextToken
    } while (nextToken)

    // Filter for Anthropic models (SYSTEM_DEFINED filtering handled in query)
    return allProfiles
      .filter(profile => profile.inferenceProfileId?.includes('anthropic'))
      .map(profile => profile.inferenceProfileId)
      .filter(Boolean) as string[]
  } catch (error) {
    logError(error as Error)
    throw error
  }
})

/**
 * Find the first inference profile that names `modelId` as a whole model ID.
 *
 * A plain substring test is wrong because a model ID is a prefix of its later
 * versions: `claude-opus-5` is inside `global.anthropic.claude-opus-5-6`, and
 * with that profile listed first, Opus 5 would resolve to Opus 5.6. So the ID
 * must not be followed by a version continuation, i.e. a digit or `-<digit>`.
 * What may follow is the end of the string or a profile suffix such as `-v1`,
 * `:0` or `@20250101`. Dated IDs already carry their date, so for them the
 * next character is the `-v` suffix and the same rule holds.
 */
export function findFirstMatch(
  profiles: string[],
  modelId: string,
): string | null {
  return profiles.find(p => containsModelId(p, modelId)) ?? null
}

function containsModelId(profile: string, modelId: string): boolean {
  for (
    let at = profile.indexOf(modelId);
    at !== -1;
    at = profile.indexOf(modelId, at + 1)
  ) {
    if (!/^-?\d/.test(profile.slice(at + modelId.length))) {
      return true
    }
  }
  return false
}

async function createBedrockClient() {
  const { BedrockClient } = await import('@aws-sdk/client-bedrock')
  // Match the Anthropic Bedrock SDK's region behavior exactly:
  // - Reads AWS_REGION or AWS_DEFAULT_REGION env vars (not AWS config files)
  // - Falls back to 'us-east-1' if neither is set
  // This ensures we query profiles from the same region the client will use
  const region = getAWSRegion()

  const skipAuth = isEnvTruthy(process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH)

  const clientConfig: ConstructorParameters<typeof BedrockClient>[0] = {
    region,
    ...(process.env.ANTHROPIC_BEDROCK_BASE_URL && {
      endpoint: process.env.ANTHROPIC_BEDROCK_BASE_URL,
    }),
    ...(await getAWSClientProxyConfig()),
    ...(skipAuth && {
      requestHandler: new (
        await import('@smithy/node-http-handler')
      ).NodeHttpHandler(),
      httpAuthSchemes: [
        {
          schemeId: 'smithy.api#noAuth',
          identityProvider: () => async () => ({}),
          signer: new (await import('@smithy/core')).NoAuthSigner(),
        },
      ],
      httpAuthSchemeProvider: () => [{ schemeId: 'smithy.api#noAuth' }],
    }),
  }

  if (!skipAuth && !process.env.AWS_BEARER_TOKEN_BEDROCK) {
    // Only refresh credentials if not using API key authentication
    const cachedCredentials = await refreshAndGetAwsCredentials()
    if (cachedCredentials) {
      clientConfig.credentials = {
        accessKeyId: cachedCredentials.accessKeyId,
        secretAccessKey: cachedCredentials.secretAccessKey,
        sessionToken: cachedCredentials.sessionToken,
      }
    }
  }

  return new BedrockClient(clientConfig)
}

export async function createBedrockRuntimeClient() {
  const { BedrockRuntimeClient } = await import(
    '@aws-sdk/client-bedrock-runtime'
  )
  const region = getAWSRegion()
  const skipAuth = isEnvTruthy(process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH)

  const clientConfig: ConstructorParameters<typeof BedrockRuntimeClient>[0] = {
    region,
    ...(process.env.ANTHROPIC_BEDROCK_BASE_URL && {
      endpoint: process.env.ANTHROPIC_BEDROCK_BASE_URL,
    }),
    ...(await getAWSClientProxyConfig()),
    ...(skipAuth && {
      // BedrockRuntimeClient defaults to HTTP/2 without fallback
      // proxy servers may not support this, so we explicitly force HTTP/1.1
      requestHandler: new (
        await import('@smithy/node-http-handler')
      ).NodeHttpHandler(),
      httpAuthSchemes: [
        {
          schemeId: 'smithy.api#noAuth',
          identityProvider: () => async () => ({}),
          signer: new (await import('@smithy/core')).NoAuthSigner(),
        },
      ],
      httpAuthSchemeProvider: () => [{ schemeId: 'smithy.api#noAuth' }],
    }),
  }

  if (!skipAuth && !process.env.AWS_BEARER_TOKEN_BEDROCK) {
    // Only refresh credentials if not using API key authentication
    const cachedCredentials = await refreshAndGetAwsCredentials()
    if (cachedCredentials) {
      clientConfig.credentials = {
        accessKeyId: cachedCredentials.accessKeyId,
        secretAccessKey: cachedCredentials.secretAccessKey,
        sessionToken: cachedCredentials.sessionToken,
      }
    }
  }

  return new BedrockRuntimeClient(clientConfig)
}

/**
 * How long a failed GetInferenceProfile lookup is remembered before the next
 * request may try again. Long enough that a profile which never resolves
 * (deleted, no permission) does not put a network call in front of every
 * request; short enough that a transient failure (expired SSO session,
 * throttling, a network blip) costs a few requests, not the session.
 */
export const INFERENCE_PROFILE_RETRY_MS = 60_000

// A successful lookup is cached for the life of the process: a profile's
// backing model does not change under a running session. A failed one (null)
// is cached until `retryAt`. The promise is stored, so concurrent callers share
// one lookup.
const inferenceProfileLookups = new Map<
  string,
  { result: Promise<string | null>; retryAt?: number }
>()

export function getInferenceProfileBackingModel(
  profileId: string,
): Promise<string | null> {
  const cached = inferenceProfileLookups.get(profileId)
  if (cached && (cached.retryAt === undefined || Date.now() < cached.retryAt)) {
    return cached.result
  }
  // lookUpInferenceProfileBackingModel catches its own errors today. The
  // catch here keeps that true if it ever stops doing so: a rejection would
  // otherwise be stored with no retryAt (cached for good), rethrown to every
  // caller, and left unhandled on the bookkeeping chain below.
  const entry: { result: Promise<string | null>; retryAt?: number } = {
    result: lookUpInferenceProfileBackingModel(profileId).catch(
      (error: unknown) => {
        logError(error as Error)
        return null
      },
    ),
  }
  inferenceProfileLookups.set(profileId, entry)
  void entry.result.then(
    backingModel => {
      if (backingModel === null) {
        entry.retryAt = Date.now() + INFERENCE_PROFILE_RETRY_MS
      }
    },
    () => {
      entry.retryAt = Date.now() + INFERENCE_PROFILE_RETRY_MS
    },
  )
  return entry.result
}

/** Test hook: forget every lookup and every recorded resolution. */
export function resetInferenceProfileLookupsForTesting(): void {
  inferenceProfileLookups.clear()
  clearInferenceProfileBackingModels()
}

async function lookUpInferenceProfileBackingModel(
  profileId: string,
): Promise<string | null> {
  try {
    const [client, { GetInferenceProfileCommand }] = await Promise.all([
      createBedrockClient(),
      import('@aws-sdk/client-bedrock'),
    ])
    const command = new GetInferenceProfileCommand({
      inferenceProfileIdentifier: profileId,
    })
    const response = await client.send(command)

    if (!response.models || response.models.length === 0) {
      return null
    }

    // Use the first model as the primary backing model for cost calculation
    // In practice, application inference profiles typically load balance between
    // similar models with the same cost structure
    const primaryModel = response.models[0]
    if (!primaryModel?.modelArn) {
      return null
    }

    // Extract model name from ARN
    // ARN format: arn:aws:bedrock:region:account:foundation-model/model-name
    const lastSlashIndex = primaryModel.modelArn.lastIndexOf('/')
    const backingModel =
      lastSlashIndex >= 0
        ? primaryModel.modelArn.substring(lastSlashIndex + 1)
        : primaryModel.modelArn
    // Make the resolution visible to the synchronous registry lookups
    // (getCanonicalName) that decide per-model request parameters.
    recordInferenceProfileBackingModel(profileId, backingModel)
    return backingModel
  } catch (error) {
    logError(error as Error)
    return null
  }
}

/**
 * Resolve the model a Bedrock request will actually run on, before anything
 * decides per-model request parameters from the model string. For an
 * application inference profile ARN this is the profile's backing model, and
 * as a side effect getCanonicalName starts answering for the ARN too, so every
 * registry lookup on the request path (thinking, temperature, tool_choice,
 * effort, betas) sees the real model.
 *
 * A resolved profile is looked up once per process. A failed lookup is
 * remembered for INFERENCE_PROFILE_RETRY_MS and then retried by the next
 * request, so a transient failure does not pin the session to the unresolved
 * behaviour and a permanent one costs at most one call per interval. On
 * failure the model string is returned unchanged and callers behave as they
 * did before this existed; nothing throws. Any other model, or any other
 * provider, returns immediately with no I/O.
 */
export async function resolveBedrockRequestModel(
  model: string,
  provider: APIProvider = getAPIProvider(),
): Promise<string> {
  if (provider !== 'bedrock' || !isApplicationInferenceProfile(model)) {
    return model
  }
  return (
    (await getInferenceProfileBackingModel(inferenceProfileKey(model))) ?? model
  )
}

/**
 * Check if a model ID is a foundation model (e.g., "anthropic.claude-sonnet-4-5-20250929-v1:0")
 */
export function isFoundationModel(modelId: string): boolean {
  return modelId.startsWith('anthropic.')
}

/**
 * Cross-region inference profile prefixes for Bedrock.
 * These prefixes allow routing requests to models in specific regions.
 */
const BEDROCK_REGION_PREFIXES = ['us', 'eu', 'apac', 'global'] as const

/**
 * Extract the model/inference profile ID from a Bedrock ARN.
 * If the input is not an ARN, returns it unchanged.
 *
 * ARN format: arn:aws:bedrock:<region>:<account>:inference-profile/<profile-id>
 * Also handles: arn:aws:bedrock:<region>:<account>:application-inference-profile/<profile-id>
 * And foundation model ARNs: arn:aws:bedrock:<region>::foundation-model/<model-id>
 */
export function extractModelIdFromArn(modelId: string): string {
  if (!modelId.startsWith('arn:')) {
    return modelId
  }
  const lastSlashIndex = modelId.lastIndexOf('/')
  if (lastSlashIndex === -1) {
    return modelId
  }
  return modelId.substring(lastSlashIndex + 1)
}

export type BedrockRegionPrefix = (typeof BEDROCK_REGION_PREFIXES)[number]

/**
 * Extract the region prefix from a Bedrock cross-region inference model ID.
 * Handles both plain model IDs and full ARN format.
 * For example:
 * - "eu.anthropic.claude-sonnet-4-5-20250929-v1:0" → "eu"
 * - "us.anthropic.claude-3-7-sonnet-20250219-v1:0" → "us"
 * - "arn:aws:bedrock:ap-northeast-2:123:inference-profile/global.anthropic.claude-opus-4-6-v1" → "global"
 * - "anthropic.claude-3-5-sonnet-20241022-v2:0" → undefined (foundation model)
 * - "claude-sonnet-4-5-20250929" → undefined (first-party format)
 */
export function getBedrockRegionPrefix(
  modelId: string,
): BedrockRegionPrefix | undefined {
  // Extract the inference profile ID from ARN format if present
  // ARN format: arn:aws:bedrock:<region>:<account>:inference-profile/<profile-id>
  const effectiveModelId = extractModelIdFromArn(modelId)

  for (const prefix of BEDROCK_REGION_PREFIXES) {
    if (effectiveModelId.startsWith(`${prefix}.anthropic.`)) {
      return prefix
    }
  }
  return undefined
}

/**
 * Apply a region prefix to a Bedrock model ID.
 * If the model already has a different region prefix, it will be replaced.
 * If the model is a foundation model (anthropic.*), the prefix will be added.
 * If the model is not a Bedrock model, it will be returned as-is.
 *
 * For example:
 * - applyBedrockRegionPrefix("us.anthropic.claude-sonnet-4-5-v1:0", "eu") → "eu.anthropic.claude-sonnet-4-5-v1:0"
 * - applyBedrockRegionPrefix("anthropic.claude-sonnet-4-5-v1:0", "eu") → "eu.anthropic.claude-sonnet-4-5-v1:0"
 * - applyBedrockRegionPrefix("claude-sonnet-4-5-20250929", "eu") → "claude-sonnet-4-5-20250929" (not a Bedrock model)
 */
export function applyBedrockRegionPrefix(
  modelId: string,
  prefix: BedrockRegionPrefix,
): string {
  // Check if it already has a region prefix and replace it
  const existingPrefix = getBedrockRegionPrefix(modelId)
  if (existingPrefix) {
    return modelId.replace(`${existingPrefix}.`, `${prefix}.`)
  }

  // Check if it's a foundation model (anthropic.*) and add the prefix
  if (isFoundationModel(modelId)) {
    return `${prefix}.${modelId}`
  }

  // Not a Bedrock model format, return as-is
  return modelId
}
