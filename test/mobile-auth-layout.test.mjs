import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../public/'+path,import.meta.url),'utf8');
test('the narrow auth view loads after base styles and keeps setup and MFA markup',()=>{
 const html=read('index.html'), css=read('mobile-auth.css');
 assert.ok(html.indexOf('/mobile-auth.css')>html.indexOf('/design-v2.css'));
 assert.match(html,/viewport-fit=cover/);
 for (const id of ['login-form','setup-form','login-mfa']) assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(css,/@media \(max-width: 760px\)/);
 assert.match(css,/min-height: 100svh/);
 assert.match(css,/align-content: safe center/);
 assert.match(css,/overflow: visible/);
 assert.match(css,/env\(safe-area-inset-bottom\)/);
 assert.match(css,/font-size: 16px/);
 for (const rule of css.matchAll(/height:\s*([^;]+);/g)) assert.notEqual(rule[1],'100%');
});
