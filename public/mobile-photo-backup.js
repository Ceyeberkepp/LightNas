// The native host owns permissions, pairing, the persistent queue, and uploads.
// The browser must not infer "on" from a key, a preference, or a button click.
export const photoBackupMarkup = `
<div class="mobile-files-setting-group" data-mobile-photo-backup>
  <span class="eyebrow">PHONE PHOTOS</span>
  <label>Back up to LightNAS Photos
    <select data-photo-backup-mode>
      <option value="library-and-new">Entire library and new photos</option>
      <option value="new-only">New photos only</option>
    </select>
  </label>
  <button class="secondary" type="button" role="switch" aria-checked="false" data-photo-backup-switch disabled>Off</button>
  <p class="muted" data-photo-backup-status role="status">Checking photo backup…</p>
  <details><summary>Advanced: existing phone automation</summary>
    <button class="secondary" type="button" data-open-phone-sync-from-settings>Manage manual sync key</button>
  </details>
</div>`;

const modes = new Set(['library-and-new', 'new-only']);

export function bindMobilePhotoBackup(root, native) {
  const toggle = root.querySelector('[data-photo-backup-switch]');
  const mode = root.querySelector('[data-photo-backup-mode]');
  const status = root.querySelector('[data-photo-backup-status]');
  const supported = typeof native?.getStatus === 'function' && typeof native?.setBackup === 'function';
  let busy = false, established = false, on = false;

  function show(current) {
    if (!current || typeof current.enabled !== 'boolean' || (current.enabled && !modes.has(current.mode))) {
      throw Error('Invalid native backup status');
    }
    established = true;
    on = current.enabled && current.permission === 'full' && current.queueReady === true;
    if (modes.has(current.mode)) mode.value = current.mode;
    toggle.setAttribute('aria-checked', String(on));
    if (on) status.textContent = mode.value === 'new-only'
      ? 'New photos will back up to LightNAS Photos.'
      : 'Existing and new photos will back up to LightNAS Photos.';
    else status.textContent = current.reason === 'photos-permission' || (current.enabled && current.permission !== 'full')
      ? 'Allow full photo access on this phone to turn backup on.'
      : current.enabled ? 'Backup is not running yet.' : 'Photo backup is off. Photos already backed up are kept.';
    toggle.textContent = on ? 'On' : 'Off';
  }

  function unavailable(message) {
    established = false;
    on = false;
    toggle.setAttribute('aria-checked', 'false');
    toggle.textContent = 'Unavailable';
    status.textContent = message;
  }

  function controls() {
    toggle.disabled = !supported || busy || !established;
    mode.disabled = !supported || busy || !established || on;
  }

  async function refresh() {
    if (!supported) {
      unavailable('Automatic photo backup requires the native LightNAS app. The mobile website cannot read your photo library.');
      controls();
      return;
    }
    if (busy) return;
    busy = true;
    controls();
    try { show(await native.getStatus()); }
    catch { unavailable('Could not confirm backup status. Reopen Settings to try again.'); }
    finally { busy = false; controls(); }
  }

  toggle.addEventListener('click', async () => {
    if (!supported || !established || busy || !modes.has(mode.value)) return;
    busy = true;
    controls();
    try {
      await native.setBackup({ enabled: !on, mode: mode.value });
      show(await native.getStatus());
    } catch {
      unavailable('Could not confirm the change. Reopen Settings to check photo backup.');
    } finally {
      busy = false;
      controls();
    }
  });
  controls();
  return refresh;
}
