# Claude Auto Continue

A Chrome extension that watches your Claude conversation for the
"out of messages until X:XX PM" banner and, once the usage limit resets,
automatically sends:

> Please continue from where you stopped

It works **even if the Claude tab is closed** — the extension's background
service worker re-opens the chat at the right time, types the prompt, and
clicks Send. Useful if you want Claude to keep working through your night.

---

## How it works

```
┌─────────────────────┐     LIMIT_DETECTED       ┌──────────────────────┐
│  content.js          │ ───────────────────────▶│  background.js       │
│  (runs in claude.ai) │                          │  (service worker)    │
│                      │                          │                      │
│  • watches the DOM   │                          │  • saves the time    │
│  • parses "until"    │                          │  • sets chrome.alarm │
│  • types the prompt  │◀───── SEND_PROMPT ───────│  • opens/focuses tab │
└─────────────────────┘                          └──────────────────────┘
                                                          ▲
                                                          │ alarm fires
                                                          │ at reset+30s
                                                          │ (even if no tab)
```

**Why it only fires when there was a real limit message:** scheduling only
happens after `parseLimitMessage` matches the banner text. With no banner,
nothing is stored, no alarm is set, and the extension does nothing on its
own. Once a prompt has been sent successfully the entry is cleared.

---

## Project layout

```
claude-auto-continue/
├── manifest.json               Manifest V3 config
├── background.js               Service worker (alarms, tab management)
├── content.js                  Glues observer + sender + messaging together
├── lib/
│   ├── timeParser.js           Pure parser (also runs in Node tests)
│   ├── selectors.js            DOM selectors in one place — update here
│   │                            if Claude changes its UI
│   ├── limitObserver.js        Throttled MutationObserver
│   └── promptSender.js         Types into ProseMirror, clicks Send
├── popup/
│   ├── popup.html              "Scheduled / not scheduled" status UI
│   ├── popup.css
│   └── popup.js
├── icons/
│   ├── icon16.png  icon48.png  icon128.png
├── tests/
│   ├── timeParser.test.js      Unit tests for the parser
│   └── domIntegration.test.js  Wires observer + sender to a DOM shim
└── README.md
```

---

## Installation (load as an unpacked extension)

1. Open Chrome and go to **`chrome://extensions`**.
2. Turn on the **Developer mode** toggle (top-right).
3. Click **Load unpacked**.
4. Select the **`claude-auto-continue`** folder (the one that contains
   `manifest.json`).
5. The extension appears in your toolbar. Pin it if you want quick access
   to the status popup.
6. Open Claude (`https://claude.ai`). The content script auto-attaches.

That's it. The next time Claude shows a usage-limit message, the extension
schedules itself. You can click the toolbar icon to see what is armed
("Will fire at: …") and cancel it if you change your mind.

---

## How to test it

### Automated tests

Run the unit and DOM-integration tests with Node 18+ (no dependencies):

```bash
node --test tests/timeParser.test.js
node --test tests/domIntegration.test.js
node --test tests/urlValidation.test.js
```

Expected output ends with something like:

```
# tests 23
# pass 23
# fail 0
```

The tests cover:

- 12-hour and 24-hour locale parsing
- AM/PM edge cases (12:00 AM, 12:00 PM)
- Past-time rollover to "tomorrow"
- Rejection of unrelated text and invalid ranges
- The MutationObserver firing exactly once per detected banner
- The prompt sender typing into a ProseMirror editor, clicking Send,
  and refusing to overwrite a non-empty editor

### Manual end-to-end test

Without waiting for an actual rate limit, you can fake one to verify the
whole pipeline:

1. Load the unpacked extension.
2. Open Claude in a tab — let's call this *Chat A*.
3. Right-click the toolbar icon → **Inspect popup**, or open
   `chrome://extensions` → **Service worker** under the extension to get
   the service-worker DevTools console.
4. In the service-worker console, paste this. It grabs the URL of whatever
   Claude chat tab is currently open (so you cannot typo it), and schedules
   the fire 60 s from now:

   ```js
   const [tab] = await chrome.tabs.query({
     url: ['https://claude.ai/chat/*', 'https://claude.com/chat/*'],
   });
   if (!tab) throw new Error('Open a Claude chat in some window first.');

   const fireAt = Date.now() + 60_000;
   await chrome.storage.local.set({
     pendingContinuation: {
       resetTimestamp: fireAt - 30_000,
       chatUrl: tab.url,
       fireAt,
       scheduledAt: Date.now(),
     },
   });
   await chrome.alarms.clear('continueAlarm');
   await chrome.alarms.create('continueAlarm', { when: fireAt });
   console.log('Scheduled at', new Date(fireAt).toString(), 'on', tab.url);
   ```

   > **Don't hand-edit the snippet.** The previous version of this README
   > had a `'PASTE_YOUR_CHAT_URL_HERE'` placeholder which, if pasted
   > literally, made Chrome try to navigate to a relative path under
   > `chrome-extension://...` and threw `ERR_FILE_NOT_FOUND`. The version
   > above can't make that mistake. If you ever end up in a stuck state,
   > clear it with `await chrome.storage.local.clear(); await chrome.alarms.clearAll();`

5. Optionally close the Claude tab to confirm the "tab is closed" path.
6. Wait ~60 seconds. The tab should re-open (or focus), and
   "Please continue from where you stopped" should be typed and sent.

### Sanity-check the detection path

In *Chat A*'s DevTools console (`F12` on the Claude page) — **not** the
service worker console — paste this to inject a fake banner:

```js
const fake = document.createElement('div');
fake.textContent = 'You are out of free messages until ' +
  new Date(Date.now() + 90_000).toLocaleTimeString([], {
    hour: 'numeric', minute: '2-digit', hour12: true
  }).replace(/^0/, '');
document.body.appendChild(fake);
```

Within a second you should see in the page console:

```
[CAC] Limit detected. Reset at <some future time> for https://claude.ai/...
```

Open the extension popup — it should now say **"Continuation armed."**
After the chosen time + 30 s, the prompt should fire.

Remember to remove `fake` (`fake.remove()`) when you're done, and click
**Cancel scheduled continuation** in the popup so the test fire doesn't
trigger later.

---

## Customising

- **Change the prompt text** — edit the `PROMPT_TEXT` constant at the top
  of both `background.js` and `content.js`.
- **Change the 30-second buffer** — edit `POST_RESET_BUFFER_MS` in
  `background.js` (and the matching constant in `content.js`).
- **Claude UI changed and detection broke?** Update `lib/selectors.js`
  (`editor` or `sendButton`) and the regexes in `lib/timeParser.js`.
- **Want to disable temporarily?** Click the toolbar icon →
  *Cancel scheduled continuation*, or disable the extension on
  `chrome://extensions`.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Popup says "Loading…" forever | Service worker is asleep and slow to wake | Reload the popup, or open `chrome://extensions` and click the extension's "Service worker" link once |
| Prompt never fires | Claude updated its DOM | Check the page console for `[CAC]` logs and update `lib/selectors.js` |
| Prompt is typed but Send button doesn't react | Button stayed `disabled` longer than the wait window | Increase `SEND_BUTTON_ENABLE_WAIT_MS` in `lib/promptSender.js` |
| "Limit detected" fires on a random message in chat | Someone literally wrote "out of free messages until …" in chat | The regex requires that exact phrase — false positives are rare. You can tighten by adding a parent-element check in `limitObserver.js` |
| Fires twice | Shouldn't happen — `__CAC_FIRED` page-scoped flag plus pending-clear logic prevents it. If it does, please report which path fired (background message vs on-load) |

---

## Permissions explained

- **`storage`** — to remember the pending continuation across service-worker restarts.
- **`alarms`** — to wake the service worker exactly when the limit resets, even with no Claude tab open.
- **`tabs`** — to find an existing Claude tab or open a new one at the saved chat URL.
- **`host_permissions: https://claude.ai/*, https://claude.com/*`** — the content script only runs on Claude.

No data ever leaves your browser. No analytics, no network calls.
