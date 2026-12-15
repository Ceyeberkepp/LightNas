import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const css=readFileSync(new URL('../public/workspace-pages.css',import.meta.url),'utf8');
const page=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');

test('mobile-only storage layout shrinks volume cards instead of clipping their actions',()=>{
 const block=css.slice(css.lastIndexOf('/* Keep storage discovery'));
 assert.ok(block.startsWith('/* Keep storage discovery'));
 assert.match(block,/@media \(max-width: 760px\)/);
 assert.match(block,/#content\[data-current-view="storage"\] #storage-manager :is\(\.inventory-grid,\.storage-volume-chips\)/);
 assert.match(block,/minmax\(min\(100%, 250px\), 1fr\)/);
 assert.match(block,/\.volume-title,\.storage-volume-capacity\)\s*\{\s*flex-wrap: wrap/);
 assert.match(block,/\.available-volume-card > button\s*\{\s*max-width: 100%/);
 assert.ok(page.indexOf('/workspace-pages.css')>page.indexOf('/design-v2.css'));
});
