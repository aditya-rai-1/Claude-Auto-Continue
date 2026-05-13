/**
 * DOM selectors for Claude's chat interface.
 *
 * Centralised so they can be updated in a single place when Claude's UI
 * changes. Each entry is either a single selector string or an ordered list
 * of fallback selectors (first match wins).
 */
(function (root) {
  'use strict';

  const SELECTORS = {
    // The ProseMirror contenteditable that accepts user prompts.
    editor: 'div[contenteditable="true"].ProseMirror, div[contenteditable="true"]',

    // The "Send" button. We try the most specific selectors first.
    sendButton: [
      'button[aria-label="Send message" i]',
      'button[aria-label^="Send" i]',
      'button[aria-label*="Send" i]',
      'button[data-testid*="send" i]',
      'fieldset button[type="button"]:has(svg)',
    ],
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SELECTORS };
  } else {
    root.CAC = root.CAC || {};
    root.CAC.SELECTORS = SELECTORS;
  }
})(typeof self !== 'undefined' ? self : this);
