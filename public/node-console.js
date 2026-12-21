const status = document.querySelector('#status');
const terminalElement = document.querySelector('#terminal');

if (!window.Terminal || !window.FitAddon?.FitAddon) {
  status.textContent = 'Interactive terminal component unavailable';
  status.classList.add('error');
  throw new Error('Xterm did not load');
}

const terminal = new window.Terminal({
  cursorBlink: true,
  convertEol: true,
  scrollback: 10000,
  fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
  fontSize: 14,
  lineHeight: 1.15,
  theme: {
    background: '#020608', foreground: '#baf7dc', cursor: '#e8fff7',
    cursorAccent: '#020608', selectionBackground: '#176f6280',
    black: '#071019', brightBlack: '#526773'
  }
});
const fitAddon = new window.FitAddon.FitAddon();
terminal.loadAddon(fitAddon);
terminal.open(terminalElement);

const fit = () => {
  try { fitAddon.fit(); } catch {}
};
requestAnimationFrame(() => { fit(); terminal.focus(); });
let fitFrame = 0;
const observer = new ResizeObserver(() => {
  if (fitFrame) return;
  fitFrame = requestAnimationFrame(() => { fitFrame = 0; fit(); });
});
observer.observe(terminalElement);
terminalElement.addEventListener('pointerdown', () => terminal.focus());

const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
let socket = null;
let reconnectTimer = null;
let closing = false;
let attempts = 0;
const maxAttempts = 5;

function sendTerminalInput(data) {
  if (!data) return;
  if (socket?.readyState !== WebSocket.OPEN) { status.textContent = 'Not connected · input not sent'; return; }
  if (socket.bufferedAmount > 1024 * 1024 || new TextEncoder().encode(data).length > 1024 * 1024) { status.textContent = 'Terminal input too large or connection busy · input not sent'; return; }
  try { socket.send(data); } catch { status.textContent = 'Connection interrupted · input not sent'; }
}
terminal.onData(sendTerminalInput);
terminal.onBinary(data => {
  if (socket?.readyState !== WebSocket.OPEN) return;
  const bytes = new Uint8Array(data.length);
  for (let index = 0; index < data.length; index += 1) bytes[index] = data.charCodeAt(index) & 255;
  if (socket.bufferedAmount <= 1024 * 1024 && bytes.length <= 1024 * 1024) { try { socket.send(bytes); } catch { status.textContent = 'Connection interrupted · input not sent'; } }
});

function scheduleReconnect() {
  if (closing || reconnectTimer) return;
  if (attempts >= maxAttempts) {
    status.textContent = 'Disconnected · reopen the terminal to retry';
    status.classList.add('error');
    terminal.writeln('\r\n[Connection unavailable. Close and reopen the terminal to retry.]');
    return;
  }
  const delay = Math.min(10000, 750 * 2 ** attempts);
  status.textContent = `Reconnecting in ${Math.ceil(delay / 1000)}s…`;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

function connect() {
  if (closing || socket) return;
  attempts += 1;
  terminal.reset();
  status.classList.remove('error');
  status.textContent = attempts === 1 ? 'Connecting…' : 'Reconnecting…';
  fit();
  const current = new WebSocket(`${protocol}//${location.host}/api/console/node`);
  socket = current;
  let openedAt = 0;
  current.binaryType = 'arraybuffer';

  current.addEventListener('open', () => {
    if (closing || socket !== current) return;
    openedAt = Date.now();
    status.textContent = 'Connected · privileged interactive shell';
    terminal.focus();
  });
  current.addEventListener('message', event => {
    if (closing || socket !== current) return;
    if (event.data instanceof ArrayBuffer) terminal.write(new Uint8Array(event.data));
    else terminal.write(String(event.data ?? ''));
  });
  current.addEventListener('close', event => {
    if (socket !== current) return;
    socket = null;
    if (closing) return;
    if (event.code === 1000 || event.code === 1008 || event.code === 1009) {
      status.textContent = 'Terminal closed';
      terminal.writeln('\r\n[Terminal closed. Reopen it to start another session.]');
      return;
    }
    if (openedAt && Date.now() - openedAt >= 30000) attempts = 0;
    scheduleReconnect();
  });
  current.addEventListener('error', () => {
    if (closing || socket !== current) return;
    status.textContent = 'Connection interrupted · reconnecting';
    status.classList.add('error');
  });
}

window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
window.addEventListener('pagehide', () => {
  closing = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  observer.disconnect();
  if (fitFrame) cancelAnimationFrame(fitFrame);
  socket?.close();
  socket = null;
  terminal.dispose();
});
connect();