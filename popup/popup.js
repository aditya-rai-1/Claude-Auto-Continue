'use strict';

const statusEl = document.getElementById('status');
const clearBtn = document.getElementById('clear');

async function refresh() {
  let pending = null;
  try {
    pending = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
  } catch (e) {
    statusEl.textContent = 'Could not reach background worker.';
    return;
  }

  if (!pending) {
    statusEl.textContent =
      'No pending continuation. Waiting for a usage-limit message to appear in a Claude tab.';
    clearBtn.hidden = true;
    return;
  }

  const fireDate = new Date(pending.fireAt);
  const resetDate = new Date(pending.resetTimestamp);
  statusEl.innerHTML =
    '<strong>Continuation armed.</strong><br>' +
    'Limit resets: ' +
    escapeHtml(resetDate.toLocaleString()) +
    '<br>' +
    'Will fire at: ' +
    escapeHtml(fireDate.toLocaleString()) +
    '<span class="url">' +
    escapeHtml(pending.chatUrl) +
    '</span>';
  clearBtn.hidden = false;
}

clearBtn.addEventListener('click', async () => {
  try {
    await chrome.runtime.sendMessage({ type: 'CLEAR_PENDING' });
  } catch (_) {
    /* ignore */
  }
  await refresh();
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

refresh();
