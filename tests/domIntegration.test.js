'use strict';

/**
 * DOM-level integration test for the limit observer and prompt sender.
 *
 * We don't have jsdom installed in this environment, so this test builds
 * a small hand-rolled DOM shim that's just complete enough to exercise:
 *   1. The MutationObserver-driven limit observer.
 *   2. The ProseMirror-style insertText path of the prompt sender.
 *   3. The Send-button click.
 *
 * The point isn't to faithfully replicate browser behaviour; it's to
 * sanity-check that our modules wire up the way we expect.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const vm = require('vm');
const fs = require('fs');

// ---- Minimal DOM shim ------------------------------------------------------

function makeElement(tag) {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: {},
    listeners: {},
    textContent: '',
    innerText: '',
    contentEditable: 'false',
    disabled: false,
    focused: false,
    clicked: 0,
    pastedTexts: [],
    appendChild(child) {
      this.children.push(child);
      child.parentNode = this;
      _notify();
      return child;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      _notify();
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k)
        ? this.attributes[k]
        : null;
    },
    matches(selector) {
      return _matches(this, selector);
    },
    addEventListener(type, fn) {
      (this.listeners[type] || (this.listeners[type] = [])).push(fn);
    },
    dispatchEvent(ev) {
      ev.target = this;
      if (ev.type === 'paste' && ev.clipboardData) {
        this.pastedTexts.push(ev.clipboardData.getData('text/plain'));
        this.textContent += ev.clipboardData.getData('text/plain');
      }
      (this.listeners[ev.type] || []).forEach((fn) => fn(ev));
      return true;
    },
    focus() {
      this.focused = true;
    },
    click() {
      this.clicked += 1;
    },
    querySelector(sel) {
      return _query(this, sel, true);
    },
    querySelectorAll(sel) {
      return _query(this, sel, false);
    },
  };
  return el;
}

function _matches(el, selector) {
  // Extremely small subset of CSS:
  //   "tag", "tag[attr=val]", "tag[attr=val i]", "tag[attr*=val i]",
  //   "tag[attr^=val i]", "tag[attr]", "tag.class"
  selector = selector.trim();
  let tag = null;
  let rest = selector;
  const tagMatch = /^([a-zA-Z]+)/.exec(rest);
  if (tagMatch) {
    tag = tagMatch[1].toLowerCase();
    rest = rest.slice(tag.length);
  }
  if (tag && el.tagName.toLowerCase() !== tag) return false;

  while (rest.length) {
    if (rest.startsWith('.')) {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m) return false;
      const classes = (el.attributes.class || '').split(/\s+/);
      if (!classes.includes(m[1])) return false;
      rest = rest.slice(m[0].length);
      continue;
    }
    if (rest.startsWith('[')) {
      const m = /^\[([a-zA-Z0-9_:-]+)(?:([*^$|~]?=)"([^"]*)")?(?:\s+([iI]))?\]/.exec(rest);
      if (!m) return false;
      const [, attr, op, raw, flag] = m;
      const present = Object.prototype.hasOwnProperty.call(el.attributes, attr);
      if (!present) return false;
      if (op) {
        let a = el.attributes[attr];
        let b = raw;
        if (flag) { a = a.toLowerCase(); b = b.toLowerCase(); }
        let ok;
        switch (op) {
          case '=':  ok = a === b; break;
          case '*=': ok = a.indexOf(b) !== -1; break;
          case '^=': ok = a.startsWith(b); break;
          case '$=': ok = a.endsWith(b); break;
          default:   ok = false;
        }
        if (!ok) return false;
      }
      rest = rest.slice(m[0].length);
      continue;
    }
    // Unknown selector token — bail out conservatively.
    return false;
  }
  return true;
}

function _query(root, selector, single) {
  // Support comma-separated alternative selectors.
  const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
  const results = [];
  function walk(el) {
    if (el !== root) {
      for (const sel of parts) {
        try {
          if (_matches(el, sel)) { results.push(el); break; }
        } catch (_) { /* skip unsupported selectors */ }
      }
      if (single && results.length) return true;
    }
    for (const c of el.children) {
      if (walk(c)) return true;
    }
    return false;
  }
  walk(root);
  return single ? (results[0] || null) : results;
}

// ---- MutationObserver shim ------------------------------------------------

let _observers = [];
function _notify() {
  for (const obs of _observers) obs.cb([{}]);
}

class MutationObserver {
  constructor(cb) { this.cb = cb; }
  observe() { _observers.push(this); }
  disconnect() { _observers = _observers.filter((o) => o !== this); }
}

// ---- DataTransfer / ClipboardEvent shims ----------------------------------

class DataTransfer {
  constructor() { this._data = {}; }
  setData(k, v) { this._data[k] = v; }
  getData(k) { return this._data[k] || ''; }
}

class ClipboardEvent {
  constructor(type, init) {
    this.type = type;
    this.bubbles = init && init.bubbles;
    this.cancelable = init && init.cancelable;
    this.clipboardData = init && init.clipboardData;
  }
}

class InputEvent {
  constructor(type, init) {
    this.type = type;
    this.bubbles = init && init.bubbles;
    this.inputType = init && init.inputType;
    this.data = init && init.data;
  }
}

// ---- Sandbox & module loader ----------------------------------------------

function loadModule(filename, sandbox) {
  const src = fs.readFileSync(path.join(__dirname, '..', filename), 'utf8');
  vm.runInContext(src, sandbox, { filename });
}

function makeSandbox() {
  const body = makeElement('body');
  body.attributes.class = '';
  Object.defineProperty(body, 'innerText', {
    get() { return _innerTextOf(this); },
  });

  const document = {
    body,
    createElement: makeElement,
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    execCommand(cmd, _ui, val) {
      if (cmd !== 'insertText') return false;
      // Find currently focused contenteditable.
      const editor = _findFocused(body);
      if (!editor) return false;
      editor.textContent += val;
      return true;
    },
  };

  const sandbox = {
    self: {},
    document,
    MutationObserver,
    DataTransfer,
    ClipboardEvent,
    InputEvent,
    setTimeout,
    clearTimeout,
    console,
    URL,
  };
  sandbox.self.document = document;
  vm.createContext(sandbox);
  // self === global for our purposes
  sandbox.self.self = sandbox.self;
  return sandbox;
}

function _innerTextOf(el) {
  let txt = el.textContent || '';
  for (const c of el.children) txt += '\n' + _innerTextOf(c);
  return txt;
}

function _findFocused(root) {
  if (root.focused && root.contentEditable === 'true') return root;
  for (const c of root.children) {
    const f = _findFocused(c);
    if (f) return f;
  }
  return null;
}

function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---- Tests -----------------------------------------------------------------

test('limit observer fires onDetected for the limit banner text', async () => {
  const sandbox = makeSandbox();
  loadModule('lib/timeParser.js', sandbox);
  loadModule('lib/limitObserver.js', sandbox);

  const body = sandbox.document.body;
  const detections = [];

  vm.runInContext(
    `self.CAC.startLimitObserver((parsed) => { detections.push(parsed); });`,
    Object.assign(sandbox, { detections })
  );

  // Inject the banner.
  const banner = sandbox.document.createElement('div');
  banner.textContent = 'You are out of free messages until 6:40 PM';
  body.appendChild(banner);

  // Wait for the observer's 500ms debounce + a margin.
  await delay(700);

  assert.equal(detections.length, 1, 'should detect exactly once');
  assert.ok(detections[0].resetTimestamp > Date.now(), 'timestamp is in the future');
  assert.equal(detections[0].hours, 18);
  assert.equal(detections[0].minutes, 40);
});

test('limit observer does NOT fire on unrelated text', async () => {
  const sandbox = makeSandbox();
  loadModule('lib/timeParser.js', sandbox);
  loadModule('lib/limitObserver.js', sandbox);

  const body = sandbox.document.body;
  const detections = [];

  vm.runInContext(
    `self.CAC.startLimitObserver((parsed) => { detections.push(parsed); });`,
    Object.assign(sandbox, { detections })
  );

  const para = sandbox.document.createElement('p');
  para.textContent = 'Just a normal Claude message about scheduling.';
  body.appendChild(para);

  await delay(700);
  assert.equal(detections.length, 0, 'unrelated text must not fire');
});

test('prompt sender types into the editor and clicks Send', async () => {
  const sandbox = makeSandbox();
  loadModule('lib/timeParser.js', sandbox);
  loadModule('lib/selectors.js', sandbox);
  loadModule('lib/promptSender.js', sandbox);

  const body = sandbox.document.body;

  // Editor: a ProseMirror div.
  const editor = sandbox.document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  editor.attributes.class = 'ProseMirror';
  editor.contentEditable = 'true';
  body.appendChild(editor);

  // Send button.
  const sendBtn = sandbox.document.createElement('button');
  sendBtn.setAttribute('aria-label', 'Send message');
  body.appendChild(sendBtn);

  const runResult = await new Promise((resolve, reject) => {
    sandbox.__resolve = resolve;
    sandbox.__reject = reject;
    vm.runInContext(
      `self.CAC.sendPromptToClaude('Please continue from where you stopped')
        .then(__resolve, __reject);`,
      sandbox
    );
  });

  assert.equal(editor.focused, true, 'editor should have been focused');
  assert.equal(
    editor.textContent.trim(),
    'Please continue from where you stopped',
    'editor should contain the prompt text'
  );
  assert.equal(sendBtn.clicked, 1, 'send button should have been clicked once');
});

test('prompt sender refuses to overwrite a non-empty editor', async () => {
  const sandbox = makeSandbox();
  loadModule('lib/timeParser.js', sandbox);
  loadModule('lib/selectors.js', sandbox);
  loadModule('lib/promptSender.js', sandbox);

  const body = sandbox.document.body;
  const editor = sandbox.document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  editor.attributes.class = 'ProseMirror';
  editor.contentEditable = 'true';
  editor.textContent = 'I started typing this myself';
  body.appendChild(editor);

  const sendBtn = sandbox.document.createElement('button');
  sendBtn.setAttribute('aria-label', 'Send message');
  body.appendChild(sendBtn);

  let threw = null;
  await new Promise((resolve) => {
    sandbox.__resolve = resolve;
    sandbox.__reject = (e) => { threw = e; resolve(); };
    vm.runInContext(
      `self.CAC.sendPromptToClaude('replacement')
        .then(__resolve, __reject);`,
      sandbox
    );
  });

  assert.ok(threw, 'should reject');
  assert.match(String(threw.message || threw), /not empty/i);
  assert.equal(sendBtn.clicked, 0, 'must not click send');
  assert.equal(
    editor.textContent,
    'I started typing this myself',
    'must not modify the user draft'
  );
});
