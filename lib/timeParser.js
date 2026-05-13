/**
 * Time parsing utility.
 *
 * Pure function: parseLimitMessage(text, now) -> { resetTimestamp, hours, minutes } | null
 *
 * This file is written in a UMD-style wrapper so it can be loaded both as a
 * Chrome content-script (where it attaches `parseLimitMessage` to the shared
 * `CAC` global) and as a CommonJS module in Node-based unit tests.
 */
(function (root) {
  'use strict';

  // Matches the primary 12-hour limit message Claude displays, e.g.:
  //   "You are out of free messages until 6:40 PM"
  //   "You're out of messages until 11:00 AM"
  const RE_12H = /out of[\w\s']*?messages\s+until\s+(\d{1,2}):(\d{2})\s*(AM|PM)\b/i;

  // Fallback for 24-hour locales, e.g. "out of free messages until 18:40".
  const RE_24H = /out of[\w\s']*?messages\s+until\s+(\d{1,2}):(\d{2})\b(?!\s*[AaPp][Mm])/;

  /**
   * Parse a limit message and compute the absolute timestamp (in ms) at which
   * the limit resets. Returns null if no recognised pattern is found.
   *
   * @param {string} text - The page text (or any string) to scan.
   * @param {Date} [now]  - Override "now" for deterministic testing.
   * @returns {{resetTimestamp:number, hours:number, minutes:number}|null}
   */
  function parseLimitMessage(text, now) {
    if (typeof text !== 'string' || text.length === 0) return null;
    const reference = now instanceof Date ? now : new Date();

    let hours;
    let minutes;

    const m12 = text.match(RE_12H);
    if (m12) {
      hours = parseInt(m12[1], 10);
      minutes = parseInt(m12[2], 10);
      const meridiem = m12[3].toUpperCase();
      if (!isValid12h(hours, minutes)) return null;
      hours = to24Hour(hours, meridiem);
    } else {
      const m24 = text.match(RE_24H);
      if (!m24) return null;
      hours = parseInt(m24[1], 10);
      minutes = parseInt(m24[2], 10);
      if (!isValid24h(hours, minutes)) return null;
    }

    const target = new Date(reference);
    target.setHours(hours, minutes, 0, 0);
    // If the target time has already passed today, it must be tomorrow.
    if (target.getTime() <= reference.getTime()) {
      target.setDate(target.getDate() + 1);
    }

    return {
      resetTimestamp: target.getTime(),
      hours,
      minutes,
    };
  }

  function isValid12h(h, m) {
    return h >= 1 && h <= 12 && m >= 0 && m <= 59;
  }

  function isValid24h(h, m) {
    return h >= 0 && h <= 23 && m >= 0 && m <= 59;
  }

  function to24Hour(h, meridiem) {
    if (meridiem === 'AM') return h === 12 ? 0 : h;
    return h === 12 ? 12 : h + 12;
  }

  const api = { parseLimitMessage };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CAC = root.CAC || {};
    Object.assign(root.CAC, api);
  }
})(typeof self !== 'undefined' ? self : this);
