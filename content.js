/**
 * Content script — runs inside every claude.ai / claude.com page.
 *
 * Responsibilities:
 *  1. Watch for the "out of messages until X:XX PM" banner. When seen,
 *     compute the reset timestamp and ask the background worker to schedule
 *     an alarm for ~30s after the reset.
 *  2. On page load, check whether there is an already-armed continuation
 *     whose time has passed and whose chat URL matches ours — if so, send
 *     the continuation prompt directly.
 *  3. Respond to a SEND_PROMPT message from the background worker by
 *     sending the continuation prompt.
 *
 * Concurrency: a page-scoped flag (`window.__CAC_FIRED`) prevents a single
 * page load from firing the prompt twice (e.g. if both the on-load check
 * and the background message try to fire).
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'pendingContinuation';
  const PROMPT_TEXT = 'Please continue from where you stopped';
  // Buffer to add after the official reset time, so Claude's backend has
  // had a moment to actually flip the limit off.
  const POST_RESET_BUFFER_MS = 30 * 1000;

  // ---- Boot ---------------------------------------------------------------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'SEND_PROMPT') {
      fireOnce(msg.text || PROMPT_TEXT)
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
      return true; // async
    }
    return false;
  });

  self.CAC.startLimitObserver(onLimitDetected);

  // Defer the on-load fire-check a moment so the SPA can settle.
  setTimeout(() => {
    checkAndFirePending().catch((e) => console.error('[CAC] checkAndFirePending failed:', e));
  }, 1500);

  // ---- Handlers -----------------------------------------------------------

  async function onLimitDetected(parsed) {
    const chatUrl = canonicalUrl(window.location.href);
    const payload = { resetTimestamp: parsed.resetTimestamp, chatUrl };

    // Avoid spamming the background with identical reschedules.
    const existing = await getPending();
    if (
      existing &&
      existing.resetTimestamp === parsed.resetTimestamp &&
      existing.chatUrl === chatUrl
    ) {
      return;
    }

    console.log(
      '[CAC] Limit detected. Reset at',
      new Date(parsed.resetTimestamp).toString(),
      'for',
      chatUrl
    );

    try {
      await chrome.runtime.sendMessage({ type: 'LIMIT_DETECTED', payload });
    } catch (e) {
      console.error('[CAC] Failed to notify background:', e);
    }
  }

  async function checkAndFirePending() {
    const pending = await getPending();
    if (!pending) return;

    if (Date.now() < pending.resetTimestamp + POST_RESET_BUFFER_MS) return;
    if (!sameChatUrl(window.location.href, pending.chatUrl)) return;

    console.log('[CAC] Pending continuation is ready — firing now.');
    await fireOnce(PROMPT_TEXT);
  }

  async function fireOnce(text) {
    if (self.__CAC_FIRED || self.__CAC_FIRING) {
      return { skipped: true, reason: 'already-fired' };
    }
    self.__CAC_FIRING = true;
    try {
      await self.CAC.sendPromptToClaude(text);
      self.__CAC_FIRED = true;
      // Clear the pending entry so a later page reload doesn't re-fire.
      try {
        await chrome.runtime.sendMessage({ type: 'CLEAR_PENDING' });
      } catch (_) {
        /* non-fatal */
      }
      return { fired: true };
    } finally {
      self.__CAC_FIRING = false;
    }
  }

  // ---- Helpers ------------------------------------------------------------

  async function getPending() {
    try {
      const res = await chrome.storage.local.get(STORAGE_KEY);
      return res[STORAGE_KEY] || null;
    } catch (e) {
      console.error('[CAC] storage read failed:', e);
      return null;
    }
  }

  function canonicalUrl(url) {
    try {
      const u = new URL(url);
      return u.origin + u.pathname.replace(/\/$/, '');
    } catch (_) {
      return url;
    }
  }

  function sameChatUrl(a, b) {
    return canonicalUrl(a) === canonicalUrl(b);
  }
})();
