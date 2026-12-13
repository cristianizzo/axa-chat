import { expect, test } from 'bun:test'
import {
  isRecompactingTooSoon,
  MIN_TURNS_BETWEEN_AUTOCOMPACTS,
} from './recompactGuard.js'

test('never compacted: allowed', () => {
  expect(isRecompactingTooSoon(undefined)).toBe(false)
  expect(isRecompactingTooSoon({ compacted: false, turnCounter: 0 })).toBe(false)
})

test('compacted just now or a few turns ago: blocked', () => {
  expect(isRecompactingTooSoon({ compacted: true, turnCounter: 0 })).toBe(true)
  expect(
    isRecompactingTooSoon({ compacted: true, turnCounter: MIN_TURNS_BETWEEN_AUTOCOMPACTS - 1 }),
  ).toBe(true)
})

test('enough turns since the last compaction: allowed again', () => {
  expect(
    isRecompactingTooSoon({ compacted: true, turnCounter: MIN_TURNS_BETWEEN_AUTOCOMPACTS }),
  ).toBe(false)
})
