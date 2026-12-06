import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('All Files is limited to the four media/document libraries and folder uploads show progress', async () => {
  const [files, app, server] = await Promise.all([
    read('src/files.mjs'),
    read('public/app.js'),
    read('src/server.mjs')
  ]);
  assert.match(files, /export async function listAllFiles/);
  assert.match(files, /const MEDIA_LIBRARY_ROOTS = \['Documents', 'Photos', 'Videos', 'Audio'\]/);
  assert.match(files, /for \(const folder of MEDIA_LIBRARY_ROOTS\)/);
  assert.doesNotMatch(files.slice(files.indexOf('export async function listAllFiles'), files.indexOf('export async function listFiles')), /attachedVolumes\(\)/);
  assert.match(server, /url\.searchParams\.get\('all'\) === '1'/);
  assert.match(app, /webkitdirectory/);
  assert.match(app, /multiple hidden/);
  assert.match(app, /uploadFilesWithProgress/);
  assert.match(app, /XMLHttpRequest/);
  assert.match(app, /ZIP and other file types are accepted/);
  assert.match(app, /All files shows only your Documents, Photos, Videos, and Audio libraries/);
  assert.match(app, /data-file-drop/);
  assert.match(app, /event\.dataTransfer\?\.files/);
  assert.match(files, /mkdir\(await checked\(relative, false\), \{ recursive: true/);
  assert.match(app, /allFiles\s*\? state\.files\.filter\(entry => !entry\.directory && !isSystemImageFile\(entry\.name\)\)/);
});

test('Files refresh and storage hot-plug detection are explicit', async () => {
  const app = await read('public/app.js');
  assert.match(app, /data-action="refresh-files"/);
  assert.match(app, /Files refreshed\./);
  assert.match(app, /data-action="refresh-storage"/);
  assert.match(app, /autoDetectStorage/);
  assert.match(app, /setInterval\(autoDetectStorage, 12000\)/);
  assert.match(app, /New or changed storage detected\./);
});

test('ISO boots directly into the LightNAS graphical control center without a Debian login', async () => {
  const iso = await read('iso/build.sh');
  assert.match(iso, /Install LightNAS \(Graphical\)/);
  assert.match(iso, /xinit/);
  assert.match(iso, /lightnas-display-console\.service/);
  assert.match(iso, /\/usr\/bin\/xinit \/usr\/local\/bin\/lightnas-xsession/);
  assert.match(iso, /systemctl mask lightdm\.service/);
  assert.match(iso, /openbox >\/var\/log\/lightnas-openbox\.log/);
  assert.match(iso, /PRETTY_NAME="LightNAS 1\.0 \(Debian 13\)"/);
  assert.match(iso, /Name=LightNAS/);
  assert.match(iso, /plymouth-set-default-theme lightnas/);
});

test('App Store is substantially expanded and supports multi-port one-click apps', async () => {
  const runtime = await read('src/runtimes-next.mjs');
  for (const id of ['plex','emby','sonarr','radarr','prowlarr','qbittorrent','transmission','syncthing','duplicati','mealie','home-assistant','forgejo','homarr']) {
    assert.ok(runtime.includes(`id: '${id}'`), `missing catalog app ${id}`);
  }
  assert.match(runtime, /app\.extraPorts \|\| \[\]/);
  assert.match(runtime, /0\.0\.0\.0:\$\{hostPort\}:\$\{containerPort\}\/\$\{protocol\}/);

  const ports = [...runtime.matchAll(/\bid:\s*'([^']+)'[\s\S]*?\bport:\s*(\d+),\s*containerPort:/g)]
    .map(match => [match[1], Number(match[2])]);
  const seen = new Map();
  for (const [id, port] of ports) {
    assert.equal(seen.has(port), false, `duplicate App Store host port ${port}: ${seen.get(port)} and ${id}`);
    seen.set(port, id);
  }
});

test('collapsed sidebar hides its scrollbar and secondary clutter', async () => {
  const styles = await read('public/styles.css');
  assert.match(styles, /scrollbar-width: none/);
  assert.match(styles, /sidebar nav::-webkit-scrollbar/);
  assert.match(styles, /sidebar-collapsed .*data-view="pools"/s);
  assert.match(styles, /content: attr\(title\)/);
});


test('login only reveals MFA methods that the account has enabled', async () => {
  const [html, app, server, security, installer, iso] = await Promise.all([
    read('public/index.html'),
    read('public/app.js'),
    read('src/server.mjs'),
    read('public/admin-security.js'),
    read('install.sh'),
    read('iso/build.sh')
  ]);
  assert.match(html, /id="login-mfa" class="login-mfa hidden"/);
  assert.match(html, /data-login-method="totp"/);
  assert.match(html, /data-login-method="sms"/);
  assert.match(html, /data-login-method="passkey"/);
  assert.match(app, /\/api\/login\/options\?username=/);
  assert.match(app, /setLoginMethods\(\[\]\)/);
  assert.match(server, /url\.pathname === '\/api\/login\/options'/);
  assert.match(server, /function enabledMfaMethods\(account\)/);
  assert.match(server, /account\?\.totpEnabled/);
  assert.match(server, /account\?\.smsMfa\?\.enabled/);
  assert.match(server, /Array\.isArray\(account\?\.passkeys\)/);
  assert.match(server, /qrCodeDataUrl\(uri\)/);
  assert.match(security, /class="totp-qr"/);
  assert.match(installer, /qrencode/);
  assert.match(iso, /^qrencode$/m);
});

test('first install starts the control panel before slow runtime provisioning completes', async () => {
  const [installer, iso] = await Promise.all([read('install.sh'), read('iso/build.sh')]);
  assert.match(installer, /systemd-run --unit=lightnas-runtime-bootstrap/);
  assert.match(installer, /--no-block/);
  assert.match(installer, /Runtime engines will finish provisioning in the background/);
  assert.doesNotMatch(iso, /After=network-online\.target lightnas-runtime-init\.service/);
  assert.match(iso, /Wants=network-online\.target lightnas-host-agent\.service lightnas-runtime-init\.service/);
});


test('storage manager presents mounted volumes with a compact create workflow', async () => {
  const [storageUi, styles] = await Promise.all([
    read('public/storage-manager.js'),
    read('public/enhancements.css')
  ]);
  assert.match(storageUi, /attached volume\$\{dataSources\.length===1\?'':'s'\} detected/);
  assert.match(storageUi, /Ready to add/);
  assert.match(storageUi, /Use this volume/);
  assert.match(storageUi, /function sourceLabel\(source\)/);
  assert.match(storageUi, /What can this storage hold\?/);
  assert.match(storageUi, /data-storage-toggle-content/);
  assert.doesNotMatch(storageUi, /<h2>\$\{verified\?sBytes\(visible\.totalBytes\|\|0\):'Host capacity metadata required'/);
  assert.match(styles, /#lightnas-storage-dialog/);
  assert.match(styles, /\.storage-create-grid/);
  assert.match(styles, /\.storage-content-policy/);
});


test('storage create dialog never renders a silently empty volume selector', async () => {
  const storageUi = await read('public/storage-manager.js');
  const system = await read('src/system.mjs');
  assert.match(storageUi, /No writable volumes available/);
  assert.match(storageUi, /Select a volume…/);
  assert.match(storageUi, /read only/);
  assert.match(storageUi, /writableSources\.length===1/);
  assert.match(storageUi, /No usable volume detected/);
  assert.match(system, /\.lightnas-write-test-/);
  assert.match(system, /await writeFile\(probe/);
  assert.match(system, /await rm\(probe/);
});


test('large storage uploads retry failed chunks, support cancel, and stay in the Tasks dock', async () => {
  const storageUi = await read('public/storage-manager.js');
  assert.match(storageUi, /for\(let attempt=1;attempt<=3;attempt\+=1\)/);
  assert.match(storageUi, /new AbortController\(\)/);
  assert.match(storageUi, /controller\.abort\(\)/);
  assert.match(storageUi, /signal:controller\.signal/);
  assert.match(storageUi, /elapsedText/);
  assert.match(storageUi, /modal:false/);
  assert.match(storageUi, /Chunk retry/);
  assert.match(storageUi, /if\(attempt<3\)/);
  assert.match(storageUi, /progress\?\.update\(Math\.min\(99,Math\.floor\(committed\/file\.size\*100\)\),retryMessage\)/);
  assert.match(storageUi, /await sendChunk\(0\)/);
  assert.match(storageUi, /Promise\.allSettled\(Array\.from\(\{length:parallel\?3:1\},worker\)\)/);
});


test('root-owned rw mounts can be claimed as LightNAS storage through the host agent', async () => {
  const [system, pools, localHost, agent, ui] = await Promise.all([
    read('src/system.mjs'),
    read('src/storage-pools.mjs'),
    read('src/local-host.mjs'),
    read('scripts/lightnas-host-agent.py'),
    read('public/storage-manager.js')
  ]);
  assert.match(system, /mountedReadOnly/);
  assert.match(system, /needsPrivilegeSetup/);
  assert.match(pools, /localPrepareStoragePool/);
  assert.match(pools, /preparedByHostAgent/);
  assert.match(localHost, /storage-prepare/);
  assert.match(agent, /def storage_prepare\(data: dict\)/);
  assert.match(agent, /\.lightnas.*storage/s);
  assert.match(agent, /os\.chown\(root, lightnas_uid, lightnas_gid\)/);
  assert.match(ui, /READY TO CLAIM/);
  assert.match(ui, /item\.mountedReadOnly\?'disabled'/);
  assert.doesNotMatch(ui, /This mount must be writable before it can become LightNAS storage/);
});
