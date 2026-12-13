import { expect, test } from 'bun:test'
import { isCompactionFutile, MIN_COMPACTABLE_FRACTION } from './recompactGuard.js'

const THRESHOLD = 380_000

test('tiny conversation over the threshold: overhead is the cause, compaction is futile', () => {
  expect(isCompactionFutile(4_000, THRESHOLD)).toBe(true)
  expect(isCompactionFutile(0, THRESHOLD)).toBe(true)
})

test('large conversation (e.g. big tool results refilled it): compaction is allowed', () => {
  expect(isCompactionFutile(300_000, THRESHOLD)).toBe(false)
  expect(isCompactionFutile(THRESHOLD, THRESHOLD)).toBe(false)
})

test('boundary: exactly the minimum fraction is compactable', () => {
  expect(isCompactionFutile(THRESHOLD * MIN_COMPACTABLE_FRACTION, THRESHOLD)).toBe(false)
  expect(isCompactionFutile(THRESHOLD * MIN_COMPACTABLE_FRACTION - 1, THRESHOLD)).toBe(true)
})
