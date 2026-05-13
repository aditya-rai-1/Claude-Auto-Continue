'use strict';

/**
 * Targeted tests for isValidClaudeUrl in background.js.
 *
 * background.js expects to run inside a chrome-extension service worker,
 * so we evaluate it under a sandbox that stubs out the chrome.* surface
 * just enough to let the file finish loading without errors. We never
 * exercise the message- or alarm-handling code; we only need to read
 * the isValidClaudeUrl function it defines.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadIsValidClaudeUrl() {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'background.js'),
    'utf8'
  );

  // chrome.* shim — every method we touch returns either undefined or a
  // resolved promise. The runtime never invokes our handlers during load,
  // so the listeners just need to register without throwing.
  const chromeStub = {
    runtime: {
      onMessage: { addListener() {} },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
    },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    alarms: {
      onAlarm: { addListener() {} },
      clear: async () => {},
      create: async () => {},
      get: async () => null,
    },
    tabs: { query: async () => [], get: () => {}, update: async () => {}, create: async () => ({}), sendMessage: async () => ({}) },
    windows: { update: async () => {} },
  };

  const sandbox = {
    chrome: chromeStub,
    console,
    setTimeout,
    URL,
    Math,
    Date,
    Promise,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'background.js' });
  return sandbox.isValidClaudeUrl;
}

const isValidClaudeUrl = loadIsValidClaudeUrl();

test('accepts canonical Claude chat URLs', () => {
  assert.equal(isValidClaudeUrl('https://claude.ai/chat/abc-123'), true);
  assert.equal(isValidClaudeUrl('https://claude.ai/'), true);
  assert.equal(isValidClaudeUrl('https://claude.com/chat/x'), true);
});

test('accepts Claude subdomains over HTTPS', () => {
  assert.equal(isValidClaudeUrl('https://staging.claude.ai/chat/abc'), true);
  assert.equal(isValidClaudeUrl('https://www.claude.com/'), true);
});

test('rejects bare strings with no scheme (the bug we hit)', () => {
  assert.equal(isValidClaudeUrl('PASTE_YOUR_CHAT_URL_HERE'), false);
  assert.equal(isValidClaudeUrl('claude.ai/chat/abc'), false);
  assert.equal(isValidClaudeUrl(''), false);
});

test('rejects non-HTTPS schemes', () => {
  assert.equal(isValidClaudeUrl('http://claude.ai/chat/abc'), false);
  assert.equal(
    isValidClaudeUrl('chrome-extension://lppc/PASTE_YOUR_CHAT_URL_HERE'),
    false
  );
  assert.equal(isValidClaudeUrl('file:///etc/passwd'), false);
});

test('rejects non-Claude hosts', () => {
  assert.equal(isValidClaudeUrl('https://example.com/chat/abc'), false);
  assert.equal(isValidClaudeUrl('https://evilclaude.ai.com/'), false);
  assert.equal(isValidClaudeUrl('https://notclaude.ai/'), false);
});

test('rejects non-string inputs', () => {
  assert.equal(isValidClaudeUrl(null), false);
  assert.equal(isValidClaudeUrl(undefined), false);
  assert.equal(isValidClaudeUrl(123), false);
  assert.equal(isValidClaudeUrl({}), false);
});
