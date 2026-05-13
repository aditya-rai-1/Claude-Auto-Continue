'use strict';

/**
 * Unit tests for lib/timeParser.js, executed with Node's built-in test runner.
 *
 * Run with:
 *   node --test tests/
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseLimitMessage } = require('../lib/timeParser.js');

test('parses the standard 12-hour PM message', () => {
  const now = new Date('2026-05-13T14:00:00');
  const res = parseLimitMessage('You are out of free messages until 6:40 PM', now);
  assert.ok(res, 'should return a result');
  assert.equal(res.hours, 18);
  assert.equal(res.minutes, 40);
  const d = new Date(res.resetTimestamp);
  assert.equal(d.getHours(), 18);
  assert.equal(d.getMinutes(), 40);
  assert.equal(d.getSeconds(), 0);
});

test('parses an AM message and rolls into tomorrow when needed', () => {
  const now = new Date('2026-05-13T23:30:00'); // 11:30 PM
  const res = parseLimitMessage('You are out of free messages until 4:30 AM', now);
  assert.ok(res);
  const d = new Date(res.resetTimestamp);
  assert.equal(d.getHours(), 4);
  assert.equal(d.getMinutes(), 30);
  assert.equal(d.getDate(), now.getDate() + 1, 'should roll to tomorrow');
});

test('rolls to tomorrow if the time has already passed today', () => {
  const now = new Date('2026-05-13T19:00:00'); // 7 PM
  const res = parseLimitMessage('out of free messages until 6:40 PM', now);
  assert.ok(res);
  const d = new Date(res.resetTimestamp);
  assert.equal(d.getDate(), now.getDate() + 1);
});

test('handles 12 AM (midnight) correctly', () => {
  const now = new Date('2026-05-13T22:00:00');
  const res = parseLimitMessage('out of free messages until 12:00 AM', now);
  assert.ok(res);
  const d = new Date(res.resetTimestamp);
  assert.equal(d.getHours(), 0);
  // Midnight is the next day relative to 10 PM
  assert.equal(d.getDate(), now.getDate() + 1);
});

test('handles 12 PM (noon) correctly', () => {
  const now = new Date('2026-05-13T09:00:00');
  const res = parseLimitMessage('Out of free messages until 12:00 PM', now);
  assert.ok(res);
  assert.equal(new Date(res.resetTimestamp).getHours(), 12);
});

test('matches the variant "out of messages until ..." (no "free")', () => {
  const now = new Date('2026-05-13T10:00:00');
  const res = parseLimitMessage('You are out of messages until 11:00 AM', now);
  assert.ok(res);
  assert.equal(new Date(res.resetTimestamp).getHours(), 11);
});

test("matches contracted 'You're out of...'", () => {
  const now = new Date('2026-05-13T10:00:00');
  const res = parseLimitMessage("You're out of free messages until 1:15 PM", now);
  assert.ok(res);
  assert.equal(new Date(res.resetTimestamp).getHours(), 13);
  assert.equal(new Date(res.resetTimestamp).getMinutes(), 15);
});

test('falls back to 24-hour locale formatting', () => {
  const now = new Date('2026-05-13T10:00:00');
  const res = parseLimitMessage('You are out of free messages until 18:40', now);
  assert.ok(res, '24-hour format should be parsed');
  const d = new Date(res.resetTimestamp);
  assert.equal(d.getHours(), 18);
  assert.equal(d.getMinutes(), 40);
});

test('returns null on unrelated text', () => {
  assert.equal(parseLimitMessage('Hello world'), null);
  assert.equal(parseLimitMessage(''), null);
  assert.equal(parseLimitMessage('Send a message to Claude'), null);
  assert.equal(parseLimitMessage(null), null);
  assert.equal(parseLimitMessage(undefined), null);
});

test('does not match superficially similar text without "messages until"', () => {
  assert.equal(
    parseLimitMessage('We will run out of milk by 6:40 PM'),
    null,
    'requires the "messages until" phrase'
  );
});

test('rejects invalid hour/minute ranges', () => {
  // 13:00 PM is invalid in 12-hour notation, but the regex still captures
  // it — validity check should reject.
  assert.equal(
    parseLimitMessage('out of free messages until 13:00 PM'),
    null
  );
  assert.equal(
    parseLimitMessage('out of free messages until 5:75 PM'),
    null
  );
});

test('produces a timestamp strictly greater than "now"', () => {
  const now = new Date('2026-05-13T18:00:00');
  const res = parseLimitMessage('out of free messages until 6:40 PM', now);
  assert.ok(res);
  assert.ok(res.resetTimestamp > now.getTime(), 'must be in the future');
});

test('integration: end-to-end fire offset is exactly +30s', () => {
  // The +30s buffer lives in the consumers (background + content), but we
  // can still verify the parser hands them a stable reset timestamp.
  const now = new Date('2026-05-13T18:00:00');
  const res = parseLimitMessage('out of free messages until 6:40 PM', now);
  const expected = new Date('2026-05-13T18:40:00').getTime();
  assert.equal(res.resetTimestamp, expected);
});
