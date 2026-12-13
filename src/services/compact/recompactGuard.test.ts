import { expect, test } from 'bun:test'
import { isCompactionFutile } from './recompactGuard.js'

test('observed loop: 381k request, 4k of messages, ~370k threshold -> futile', () => {
  expect(isCompactionFutile(381_000, 4_000, 370_000)).toBe(true)
})

test('overhead just under the threshold but a summary tips it over -> futile', () => {
  expect(isCompactionFutile(364_000, 4_000, 368_000)).toBe(true)
})

test('regression (review): 150k overhead + 30k messages, 167k threshold -> recoverable', () => {
  expect(isCompactionFutile(180_000, 30_000, 167_000)).toBe(false)
})

test('conversation filled the context (big tool results): compaction allowed', () => {
  expect(isCompactionFutile(400_000, 300_000, 367_000)).toBe(false)
})

test('messages estimate larger than the request (estimation error): not futile', () => {
  expect(isCompactionFutile(100_000, 120_000, 367_000)).toBe(false)
})
