// Direct keyboard entry works even before guest clipboard integration is installed.
const punctuation = [
  ['`','~','Backquote'], ['-','_','Minus'], ['=','+','Equal'],
  ['[','{','BracketLeft'], [']','}','BracketRight'], ['\\','|','Backslash'],
  [';',':','Semicolon'], ["'",'"','Quote'], [',','<','Comma'],
  ['.','>','Period'], ['/','?','Slash']
];
const shiftedDigits = ')!@#$%^&*(';
export const MAX_PASTE_LENGTH = 8192;

export function planVmTyping(text, allowEnter = false) {
  const normalized = text.replace(/\r\n?/g, '\n');
  if (!normalized.length || normalized.length > MAX_PASTE_LENGTH) {
    throw new Error('Enter between 1 and 8192 characters.');
  }
  return Array.from(normalized, char => {
    if (char === '\n') {
      if (!allowEnter) throw new Error('Enable line breaks to send Enter between lines.');
      return {keysym: 0xff0d, code: 'Enter', shift: false};
    }
    const keysym = char.charCodeAt(0);
    if (/^[a-zA-Z]$/.test(char)) return {keysym, code: 'Key' + char.toUpperCase(), shift: char === char.toUpperCase()};
    if (/^[0-9]$/.test(char)) return {keysym, code: 'Digit' + char, shift: false};
    if (shiftedDigits.includes(char)) return {keysym, code: 'Digit' + shiftedDigits.indexOf(char), shift: true};
    if (char === ' ') return {keysym, code: 'Space', shift: false};
    for (const [plain, shifted, code] of punctuation) {
      if (char === plain || char === shifted) return {keysym, code, shift: char === shifted};
    }
    throw new Error('Keyboard entry supports printable US-English characters only. Use guest clipboard for other text.');
  });
}

export async function typeVmText({text, allowEnter, sendKey, isActive, pause = () => new Promise(resolve => setTimeout(resolve, 12))}) {
  const keys = planVmTyping(text, allowEnter);
  let sent = 0;
  for (const {keysym, code, shift} of keys) {
    if (!isActive()) break;
    // Explicit physical key codes and Shift support QEMU's extended key events.
    // Each key is released synchronously before yielding to the browser.
    try {
      if (shift) sendKey(0xffe1, 'ShiftLeft', true);
      try { sendKey(keysym, code, true); }
      finally { sendKey(keysym, code, false); }
    } finally {
      if (shift) sendKey(0xffe1, 'ShiftLeft', false);
    }
    sent++;
    if (sent < keys.length) await pause();
  }
  return {sent, total: keys.length};
}

export function installVmPaste({getRfb, document: doc = document, screen, report = () => {}, clipboard = () => navigator.clipboard}) {
  const el = id => doc.getElementById(id);
  const dialog = el('paste-dialog');
  const input = el('paste-input');
  const allowEnter = el('paste-enter');
  const status = el('paste-status');
  const typeButton = el('paste-type');
  const clipboardButton = el('paste-clipboard');
  const cancelButton = el('paste-close');
  const readButton = el('paste-read');
  let operation = null;
  let generation = 0;
  let guestClipboardSession = null;
  let copyRequestedAt = 0;
  let suppressedPasteKey = false;
  const update = () => {
    const ready = Boolean(getRfb());
    el('paste-open').disabled = !ready;
    typeButton.disabled = !ready || Boolean(operation);
    clipboardButton.disabled = !ready || Boolean(operation);
    readButton.disabled = Boolean(operation);
    input.disabled = Boolean(operation);
    allowEnter.disabled = Boolean(operation);
    cancelButton.textContent = operation ? 'Stop typing' : 'Close';
  };
  function open(text = '') {
    if (dialog.open || !getRfb() || operation) return;
    generation++;
    input.value = text;
    allowEnter.checked = false;
    status.textContent = '';
    update();
    dialog.showModal();
    input.focus();
  }
  function cancel() {
    generation++;
    copyRequestedAt = 0;
    if (operation) operation.cancelled = true;
  }
  function close() {
    cancel();
    generation++;
    input.value = '';
    dialog.close();
    getRfb()?.focus();
  }
  el('paste-open').addEventListener('click', () => open());
  doc.addEventListener('lightnas-vm-paste', event => open(event.detail.text));
  cancelButton.addEventListener('click', () => operation ? cancel() : close());
  dialog.addEventListener('cancel', event => { event.preventDefault(); operation ? cancel() : close(); });
  dialog.addEventListener('close', () => { if (!dialog.open) { cancel(); input.value = ''; generation++; } });
  input.addEventListener('input', () => { generation++; });
  readButton.addEventListener('click', async () => {
    const request = generation;
    try {
      const text = await navigator.clipboard.readText();
      if (dialog.open && generation === request && !operation) {
        if (text.length > MAX_PASTE_LENGTH) throw new Error('Clipboard too long');
        input.value = text;
        input.focus();
      }
    } catch {
      if (dialog.open && generation === request) status.textContent = 'Clipboard access unavailable or text too long. Paste into the text box using Ctrl+V.';
    }
  });
  clipboardButton.addEventListener('click', () => {
    const active = getRfb();
    if (!active || operation) return;
    if (!input.value.length || input.value.length > MAX_PASTE_LENGTH) {
      status.textContent = 'Enter between 1 and 8192 characters.';
      return;
    }
    try {
      active.clipboardPasteFrom(input.value);
      close();
    } catch { status.textContent = 'Guest clipboard unavailable. Try Type into VM.'; }
  });
  typeButton.addEventListener('click', async () => {
    const active = getRfb();
    if (!active || operation) return;
    const text = input.value;
    const enter = allowEnter.checked;
    try { planVmTyping(text, enter); }
    catch (error) { status.textContent = error.message; return; }
    const job = {cancelled: false};
    operation = job;
    update();
    status.textContent = 'Typing into the VM…';
    try {
      const result = await typeVmText({
        text, allowEnter: enter,
        sendKey: (...args) => active.sendKey(...args),
        isActive: () => !job.cancelled && getRfb() === active && dialog.open
      });
      if (!job.cancelled && getRfb() === active && result.sent === result.total) {
        close();
      } else if (dialog.open) {
        status.textContent = 'Typing stopped. Some text may have been entered; inspect the guest before retrying.';
        input.value = '';
      }
    } catch {
      if (dialog.open) {
        status.textContent = 'Typing interrupted. Inspect the guest before retrying.';
        input.value = '';
      }
    } finally {
      operation = null;
      update();
    }
  });

  function attach(session) {
    guestClipboardSession = null;
    copyRequestedAt = 0;
    session.addEventListener('clipboard', event => {
      if (getRfb() !== session) return;
      guestClipboardSession = session;
      if (!copyRequestedAt || Date.now() - copyRequestedAt > 3000 || !doc.hasFocus()) return;
      copyRequestedAt = 0;
      const value = event.detail?.text;
      if (typeof value === 'string') {
        try { Promise.resolve(clipboard().writeText(value)).catch(() => report('Browser blocked guest clipboard copy.')); }
        catch { report('Browser blocked guest clipboard copy.'); }
      }
    });
  }
  // Capture only when the guest display owns keyboard focus. Leave browser
  // shortcuts and ordinary Ctrl+C (including terminal interrupts) untouched.
  function inGuest(event) {
    return screen && screen.contains(event.target) && !dialog.open && getRfb();
  }
  async function pasteShortcut(event) {
    const active = inGuest(event);
    if (!active || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'c') { copyRequestedAt = Date.now(); return; }
    if (key !== 'v') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressedPasteKey = true;
    if (event.repeat || operation) return;
    const request = ++generation;
    const stillActive = () => getRfb() === active && generation === request &&
      doc.hasFocus() && screen.contains(doc.activeElement) && !dialog.open;
    let value;
    try { value = await clipboard().readText(); }
    catch { if (stillActive()) open(); return; }
    if (!stillActive() || !value) return;
    if (value.length > MAX_PASTE_LENGTH) { report('Clipboard exceeds 8192 characters.'); return; }
    // Release the shortcut modifiers before sending physical guest keys.
    for (const [sym, code] of [[0xffe3,'ControlLeft'],[0xffe4,'ControlRight'],[0xffeb,'MetaLeft'],[0xffec,'MetaRight']]) active.sendKey(sym,code,false);
    if (guestClipboardSession === active) {
      try {
        active.clipboardPasteFrom(value);
        active.sendKey(0xffe3,'ControlLeft',true);
        try { active.sendKey(0x76,'KeyV'); }
        finally { active.sendKey(0xffe3,'ControlLeft',false); }
        return;
      } catch { report('Guest clipboard transfer failed. Use Paste text.'); return; }
    }
    // Never turn multiline pasted commands into Enter keypresses silently.
    try { planVmTyping(value); }
    catch { open(value); return; }
    const job = {cancelled:false};
    operation = job; update();
    try {
      const result = await typeVmText({text:value,sendKey:(...args)=>active.sendKey(...args),
        isActive:()=>!job.cancelled && stillActive()});
      if (result.sent !== result.total) report('Paste interrupted. Check the guest before retrying.');
    } catch { report('Paste interrupted. Check the guest before retrying.'); }
    finally { operation=null; update(); }
  }
  if (screen) {
    doc.addEventListener('keydown', pasteShortcut, true);
    doc.addEventListener('keyup', event => {
      if (suppressedPasteKey && event.key.toLowerCase() === 'v') {
        suppressedPasteKey=false;
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
    doc.addEventListener('pointerdown', event => { if (screen.contains(event.target)) cancel(); }, true);
    doc.defaultView?.addEventListener('blur', cancel);
  }
  update();
  return {cancel, update, attach, get open() { return dialog.open; }};
}
