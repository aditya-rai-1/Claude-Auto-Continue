/**
 * Background service worker.
 *
 * Responsibilities:
 *  - Persist the pending continuation (reset time + chat URL) in
 *    chrome.storage.local.
 *  - Schedule a chrome.alarms alarm to fire ~30s after the reset.
 *  - When the alarm fires (even if no Claude tab is open), focus an
 *    existing tab or open a new one at the saved chat URL.
 *  - For pre-existing tabs, instruct the content script to send the
 *    prompt; for freshly-opened tabs, rely on the content script's
 *    own on-load check (with a fallback if it hasn't fired in time).
 *
 * Why two delivery paths?
 *   A content script that was already running before the reset has no
 *   way to know "now is the time" without polling. Sending it an
 *   explicit message is the cleanest signal. A content script that
 *   loads after the reset can just inspect storage and fire itself.
 *   The fireOnce guard in content.js prevents any double-fire.
 */

'use strict';

const STORAGE_KEY = 'pendingContinuation';
const ALARM_NAME = 'continueAlarm';
const PROMPT_TEXT = 'Please continue from where you stopped';
const POST_RESET_BUFFER_MS = 30 * 1000;

// How long to wait for a freshly-opened tab to reach "complete" before
// giving up. Tabs that never load are abandoned (pending stays armed).
const TAB_LOAD_TIMEOUT_MS = 45 * 1000;

// After we open a fresh tab and the content script *should* have fired
// on its own, we wait this long before checking storage — if pending
// is still there, we send an explicit SEND_PROMPT as a fallback.
const CONTENT_SELF_FIRE_GRACE_MS = 8 * 1000;

// Only these hosts are allowed as continuation targets. Prevents bogus URLs
// (e.g. a literal placeholder string left in a test snippet) from being
// resolved as relative paths under chrome-extension://...
const ALLOWED_HOSTS = new Set(['claude.ai', 'claude.com']);

function isValidClaudeUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  let u;
  try {
    u = new URL(url);
  } catch (_) {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  if (ALLOWED_HOSTS.has(u.host)) return true;
  // Allow subdomains like staging.claude.ai if anyone ever needs them.
  for (const h of ALLOWED_HOSTS) {
    if (u.host.endsWith('.' + h)) return true;
  }
  return false;
}

// ---- Message routing -------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  switch (msg.type) {
    case 'LIMIT_DETECTED':
      handleLimitDetected(msg.payload)
        .then(() => sendResponse({ ok: true }))
        .catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;

    case 'GET_STATUS':
      chrome.storage.local
        .get(STORAGE_KEY)
        .then((res) => sendResponse(res[STORAGE_KEY] || null));
      return true;

    case 'CLEAR_PENDING':
      clearPending()
        .then(() => sendResponse({ ok: true }))
        .catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;

    default:
      return false;
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  handleAlarm().catch((e) => console.error('[CAC bg] alarm handler failed:', e));
});

// Restore alarms on browser startup. Chrome generally preserves alarms,
// but recreating from storage is a robust belt-and-braces.
chrome.runtime.onStartup.addListener(() => {
  rehydrateAlarm().catch((e) => console.error('[CAC bg] rehydrate failed:', e));
});
chrome.runtime.onInstalled.addListener(() => {
  rehydrateAlarm().catch((e) => console.error('[CAC bg] rehydrate failed:', e));
});

// ---- Handlers --------------------------------------------------------------

async function handleLimitDetected(payload) {
  if (
    !payload ||
    typeof payload.resetTimestamp !== 'number' ||
    typeof payload.chatUrl !== 'string'
  ) {
    throw new Error('Invalid LIMIT_DETECTED payload');
  }
  if (!isValidClaudeUrl(payload.chatUrl)) {
    throw new Error('Refusing to schedule for non-Claude URL: ' + payload.chatUrl);
  }

  const fireAt = payload.resetTimestamp + POST_RESET_BUFFER_MS;
  const record = {
    resetTimestamp: payload.resetTimestamp,
    chatUrl: payload.chatUrl,
    fireAt,
    scheduledAt: Date.now(),
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: record });
  await chrome.alarms.clear(ALARM_NAME);
  await chrome.alarms.create(ALARM_NAME, { when: fireAt });
  console.log(
    '[CAC bg] Continuation scheduled for',
    new Date(fireAt).toString(),
    'chat:',
    payload.chatUrl
  );
}

async function handleAlarm() {
  const pending = await getPending();
  if (!pending) {
    console.log('[CAC bg] Alarm fired but no pending continuation — ignoring.');
    return;
  }

  // Sanity: if the alarm fired early for any reason, re-schedule.
  if (Date.now() < pending.resetTimestamp) {
    console.log('[CAC bg] Alarm too early, rescheduling.');
    await chrome.alarms.create(ALARM_NAME, { when: pending.fireAt });
    return;
  }

  await fireContinuation(pending);
}

async function fireContinuation(pending) {
  const targetUrl = pending.chatUrl;
  if (!isValidClaudeUrl(targetUrl)) {
    console.error(
      '[CAC bg] Refusing to fire — stored chatUrl is not a Claude URL:',
      targetUrl,
      '\nClearing the pending entry so it stops retrying.'
    );
    await clearPending();
    return;
  }
  let tab = await findClaudeTab(targetUrl);
  const isNewTab = !tab;

  if (tab) {
    try {
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId !== undefined) {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
    } catch (e) {
      console.warn('[CAC bg] Could not focus existing tab:', e);
    }
  } else {
    tab = await chrome.tabs.create({ url: targetUrl, active: true });
  }

  await waitForTabComplete(tab.id, TAB_LOAD_TIMEOUT_MS);

  if (isNewTab) {
    // The content script will see the pending entry on load and fire
    // itself. We just hold a fallback in case that path failed.
    await delay(CONTENT_SELF_FIRE_GRACE_MS);
    const still = await getPending();
    if (!still) {
      console.log('[CAC bg] Content script handled the fire itself.');
      return;
    }
    console.log('[CAC bg] Content script did not fire — sending fallback message.');
    await sendPromptMessageWithRetry(tab.id);
  } else {
    // Tab existed before the reset — its content script is already
    // running and won't re-check storage, so we must signal it.
    await sendPromptMessageWithRetry(tab.id);
  }
}

async function sendPromptMessageWithRetry(tabId, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    try {
      const reply = await chrome.tabs.sendMessage(tabId, {
        type: 'SEND_PROMPT',
        text: PROMPT_TEXT,
      });
      if (reply && reply.ok) {
        await clearPending();
        return;
      }
      if (reply && reply.skipped) {
        // Content reported it had already fired in this page session.
        await clearPending();
        return;
      }
      console.warn('[CAC bg] sendMessage reply was not OK:', reply);
    } catch (e) {
      console.warn(`[CAC bg] sendMessage attempt ${i + 1} failed:`, e && e.message);
    }
    await delay(2000);
  }
  console.error('[CAC bg] All sendMessage attempts failed. Clearing pending so it does not loop.');
  await clearPending();
}

async function rehydrateAlarm() {
  const pending = await getPending();
  if (!pending) return;
  const existing = await chrome.alarms.get(ALARM_NAME);
  if (existing && Math.abs(existing.scheduledTime - pending.fireAt) < 1000) return;
  await chrome.alarms.create(ALARM_NAME, { when: pending.fireAt });
  console.log('[CAC bg] Alarm rehydrated for', new Date(pending.fireAt).toString());
}

// ---- Helpers ---------------------------------------------------------------

async function getPending() {
  const res = await chrome.storage.local.get(STORAGE_KEY);
  return res[STORAGE_KEY] || null;
}

async function clearPending() {
  await chrome.alarms.clear(ALARM_NAME);
  await chrome.storage.local.remove(STORAGE_KEY);
}

async function findClaudeTab(targetUrl) {
  const wantPath = pathOf(targetUrl);
  const tabs = await chrome.tabs.query({});
  // 1. Exact match on origin+pathname.
  let match = tabs.find(
    (t) => t.url && pathOf(t.url) === wantPath
  );
  if (match) return match;
  // 2. Any Claude tab on the same chat (handles trailing slashes etc).
  match = tabs.find(
    (t) => t.url && sameChat(t.url, targetUrl)
  );
  return match || null;
}

function pathOf(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.replace(/\/$/, '');
  } catch (_) {
    return url;
  }
}

function sameChat(a, b) {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.host === ub.host && ua.pathname.replace(/\/$/, '') === ub.pathname.replace(/\/$/, '');
  } catch (_) {
    return false;
  }
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve) => {
    const start = Date.now();
    const check = () => {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) return resolve();
        if (tab.status === 'complete') return resolve();
        if (Date.now() - start > timeoutMs) return resolve();
        setTimeout(check, 400);
      });
    };
    check();
  });
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
