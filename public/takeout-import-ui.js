const endpoint = '/api/photos/import/takeout';
const active = new Set(['running', 'cancelling']);
const labels = new Map([
  ['idle', 'Ready to import'], ['running', 'Importing on LightNAS…'],
  ['cancelling', 'Stopping…'], ['completed', 'Import complete'],
  ['cancelled', 'Import stopped. Items already copied were kept.'],
  ['failed', 'Import failed. Check the export folder, destination, and free space.'],
]);

export const takeoutImportMarkup = () => `<div class="files-setting-box" data-takeout-import>
  <b>Google Photos import</b>
  <p class="muted">Copy photos and videos from one or more extracted parts of a Google Takeout export already on this NAS. The import keeps running if you close this page.</p>
  <p data-takeout-status role="status">Checking import status…</p>
  <p class="muted" data-takeout-counts hidden></p>
  <div class="head-actions">
    <button class="primary" data-takeout-start type="button" hidden>Start import</button>
    <button class="secondary" data-takeout-stop type="button" hidden>Stop import</button>
    <button class="secondary" data-takeout-refresh type="button">Refresh status</button>
  </div>
  <p class="form-error" data-takeout-error role="alert" hidden></p>
</div>`;

export function bindTakeoutImport(panel, request, confirm = message => window.confirm(message)) {
  if (!panel) return;
  const get = key => panel.querySelector(`[data-takeout-${key}]`);
  const status = get('status'), counts = get('counts'), error = get('error');
  const start = get('start'), stop = get('stop'), refresh = get('refresh');
  let current, timer, busy = false;
  function draw() {
    const available = current?.available === true && labels.has(current.state);
    start.hidden = !available || active.has(current.state);
    stop.hidden = !available || current.state !== 'running' || typeof current.id !== 'string';
    start.disabled = stop.disabled = refresh.disabled = busy;
    if (current) status.textContent = available ? labels.get(current.state)
      : current.state === 'not-configured' ? 'Not configured. A NAS administrator must set up the export folder and destination first.'
      : 'Google Photos import status is unavailable.';
    const values = ['copied', 'unchanged', 'conflicts', 'skipped'].map(key => current?.counts?.[key]);
    counts.hidden = !available || !values.every(value => Number.isSafeInteger(value) && value >= 0);
    counts.textContent = counts.hidden ? '' : `${values[0]} copied · ${values[1]} already present · ${values[2]} conflicts not overwritten · ${values[3]} skipped`;
  }
  async function update(action, id) {
    if (busy || !panel.isConnected) return;
    clearTimeout(timer);
    busy = true;
    error.hidden = true;
    draw();
    try {
      if (action) await request(`${endpoint}/${action}`, {
        method: 'POST', body: JSON.stringify(action === 'start' ? {confirm: true} : {confirm: true, id}),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      // The server might have accepted the request even if its response was lost.
      error.textContent = 'Could not confirm that action. Check the current import status before trying again.';
      error.hidden = false;
    }
    try {
      if (panel.isConnected) current = await request(endpoint, {signal: AbortSignal.timeout(10000)});
    } catch {
      current = {state: 'unavailable'};
      if (error.hidden) {
        error.textContent = 'Could not load the import status. Try refreshing.';
        error.hidden = false;
      }
    } finally {
      busy = false;
      if (panel.isConnected) {
        draw();
        if (current?.available === true && active.has(current.state)) timer = setTimeout(() => update(), 1500);
      }
    }
  }
  refresh.addEventListener('click', () => update());
  start.addEventListener('click', () => {
    if (!busy && !start.hidden && confirm('Start importing from the configured Google Takeout folder?')) void update('start');
  });
  stop.addEventListener('click', () => {
    const id = current?.id;
    if (!busy && !stop.hidden && confirm('Stop this import? Photos already copied will be kept.')) void update('cancel', id);
  });
  void update();
}
