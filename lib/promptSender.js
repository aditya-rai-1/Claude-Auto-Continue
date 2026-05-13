/**
 * Prompt sender — types into Claude's ProseMirror editor and clicks Send.
 *
 * Public API:
 *   CAC.sendPromptToClaude(text) -> Promise<void>
 *
 * Safety rules:
 *  - Refuses to overwrite an editor that already contains user-typed text.
 *  - Waits for the editor + send button to become available (Claude's SPA
 *    can take a moment after navigation).
 *  - Falls back from execCommand('insertText') to a synthetic paste event,
 *    which is what ProseMirror is most likely to accept.
 */
(function (root) {
  'use strict';

  const EDITOR_WAIT_MS = 15000;
  const SEND_BUTTON_WAIT_MS = 8000;
  const SEND_BUTTON_ENABLE_WAIT_MS = 4000;

  async function sendPromptToClaude(text) {
    const editor = await waitForElement(root.CAC.SELECTORS.editor, EDITOR_WAIT_MS);
    if (!editor) throw new Error('Claude editor not found');

    if (!isEditorEmpty(editor)) {
      // The user has already started typing — don't clobber their draft.
      throw new Error('Editor is not empty; skipping auto-prompt');
    }

    editor.focus();
    await delay(150);

    insertText(editor, text);

    // Give React/ProseMirror a tick to update its internal state and
    // enable the Send button.
    await delay(350);

    const sendBtn = await waitForSendButton(SEND_BUTTON_WAIT_MS);
    if (!sendBtn) throw new Error('Send button not found');

    await waitUntilEnabled(sendBtn, SEND_BUTTON_ENABLE_WAIT_MS);
    sendBtn.click();
    console.log('[CAC] Prompt dispatched.');
  }

  function isEditorEmpty(editor) {
    return (editor.textContent || '').trim() === '';
  }

  function insertText(editor, text) {
    // Method 1 — execCommand('insertText'). Despite being deprecated, this
    // is still the most reliable way to drive ProseMirror from outside.
    try {
      if (document.execCommand && document.execCommand('insertText', false, text)) {
        return;
      }
    } catch (_) {
      // Fall through.
    }

    // Method 2 — synthetic paste event with a DataTransfer payload.
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const pasteEvent = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      editor.dispatchEvent(pasteEvent);
      return;
    } catch (_) {
      // Fall through.
    }

    // Method 3 — last-resort raw DOM write + input event. Usually leaves
    // ProseMirror in a slightly inconsistent state, but works for plain text.
    editor.textContent = text;
    editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  }

  async function waitForElement(selector, timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const el = document.querySelector(selector);
      if (el) return el;
      await delay(200);
    }
    return null;
  }

  async function waitForSendButton(timeoutMs) {
    const selectors = root.CAC.SELECTORS.sendButton;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      for (const sel of selectors) {
        let btn;
        try {
          btn = document.querySelector(sel);
        } catch (_) {
          // Some selectors (e.g. :has()) may not be supported; skip.
          continue;
        }
        if (btn) return btn;
      }
      await delay(200);
    }
    return null;
  }

  async function waitUntilEnabled(btn, timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!btn.disabled && btn.getAttribute('aria-disabled') !== 'true') return;
      await delay(150);
    }
    // Even if still disabled, try anyway — better than not firing at all.
  }

  function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  root.CAC = root.CAC || {};
  root.CAC.sendPromptToClaude = sendPromptToClaude;
})(typeof self !== 'undefined' ? self : this);
