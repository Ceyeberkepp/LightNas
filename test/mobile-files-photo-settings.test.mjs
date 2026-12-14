import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('mobile Files exposes only Grid and Photos view controls', async () => {
  const [app, css] = await Promise.all([read('public/app.js'), read('public/enhancements.css')]);
  assert.match(app, /if \(mobileFiles && state\.fileView === 'list'\) state\.fileView = 'grid'/);
  assert.match(css, /@media \(max-width:760px\)[\s\S]*\[data-file-view="list"\] \{ display:none !important; \}/);
  assert.match(css, /mobile-files-settings-button/);
});

test('mobile photo mode hides Files chrome but preserves Settings and gallery', async () => {
  const [app, css] = await Promise.all([read('public/app.js'), read('public/enhancements.css')]);
  assert.match(app, /files-page \$\{effectiveFileView === 'gallery' \? 'photo-mode' : 'grid-mode'\}/);
  assert.match(app, /data-mobile-files-settings/);
  assert.match(css, /files-page\.photo-mode > \.page-head/);
  assert.match(css, /files-page\.photo-mode > \.mobile-files-settings-button/);
  assert.doesNotMatch(css, /@media \(min-width:761px\)[\s\S]*\.files-page\.photo-mode > \.page-head/);
});

test('phone sync remains available through mobile Files settings', async () => {
  const app = await read('public/app.js');
  assert.match(await read('public/mobile-photo-backup.js'), /data-open-phone-sync-from-settings/);
  assert.match(app, /bindMobilePhotoBackup\(backupCard, window\.LightNASNativePhotoBackup\)/);
  assert.match(app, /#content \.phone-sync-button/);
});

test('gallery thumbnails are rendered directly and HEIC preview support remains', async () => {
  const [app, enhancements] = await Promise.all([read('public/app.js'), read('public/enhancements.js')]);
  assert.match(app, /<img class="file-thumb"/);
  assert.match(app, /\/api\/files\/thumbnail\?path=/);
  assert.match(enhancements, /'heic', 'heif'/);
});

test('mobile viewer becomes full-screen without changing desktop viewer rules', async () => {
  const css = await read('public/enhancements.css');
  assert.match(css, /@media \(max-width:760px\)[\s\S]*\.lightnas-viewer \{[\s\S]*height:100dvh/);
  assert.match(css, /@media \(max-width:760px\)[\s\S]*object-fit:contain/);
});
