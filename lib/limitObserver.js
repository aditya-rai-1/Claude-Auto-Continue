/**
 * MutationObserver that watches the page for the "out of messages until ..."
 * banner. Throttled so we don't spin on every keystroke in long chats.
 *
 * Public API:
 *   CAC.startLimitObserver(onDetected)
 *     onDetected(parsed) is invoked with { resetTimestamp, hours, minutes }
 *     whenever a NEW reset time is detected (the same time is not re-fired).
 */
(function (root) {
  'use strict';

  const SCAN_DEBOUNCE_MS = 500;

  function startLimitObserver(onDetected) {
    if (typeof onDetected !== 'function') {
      throw new Error('startLimitObserver requires a callback');
    }

    let lastSeenTimestamp = null;
    let scanTimer = null;

    function scan() {
      // Cheap pre-filter to avoid the full regex on every mutation.
      const text = document.body && document.body.innerText;
      if (!text || text.indexOf('messages') === -1) return;

      const parsed = root.CAC.parseLimitMessage(text);
      if (!parsed) {
        // Banner has gone away; allow re-detection of the same timestamp.
        lastSeenTimestamp = null;
        return;
      }
      if (parsed.resetTimestamp === lastSeenTimestamp) return;
      lastSeenTimestamp = parsed.resetTimestamp;
      try {
        onDetected(parsed);
      } catch (e) {
        console.error('[CAC] onDetected callback threw:', e);
      }
    }

    function scheduleScan() {
      if (scanTimer !== null) clearTimeout(scanTimer);
      scanTimer = setTimeout(scan, SCAN_DEBOUNCE_MS);
    }

    // Run once on init in case the banner is already on the page.
    scheduleScan();

    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    return function stop() {
      observer.disconnect();
      if (scanTimer !== null) clearTimeout(scanTimer);
    };
  }

  root.CAC = root.CAC || {};
  root.CAC.startLimitObserver = startLimitObserver;
})(typeof self !== 'undefined' ? self : this);
