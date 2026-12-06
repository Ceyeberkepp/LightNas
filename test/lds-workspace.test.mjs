import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {LDS_SECTIONS,renderLdsWorkspace,bindLdsWorkspace} from '../public/lds-workspace.js';
test('LDS workspace includes dedicated sections and no fake live metrics',()=>{
 const html=renderLdsWorkspace({pageHead:(t,d,a)=>t+d+a,escapeHtml:x=>x,canView:id=>id==='storage'});
 assert.equal(LDS_SECTIONS.length,11);
 assert.match(html,/No live LDS cluster status is available/);
 assert.match(html,/data-view-link="storage"/);
 assert.doesNotMatch(html,/data-view-link="pools"/);
 assert.equal((html.match(/data-lds-panel=/g)||[]).length,11);
});
test('LDS navigation selects only one panel',()=>{
 const buttons=Array.from({length:3},(_,i)=>({dataset:{ldsSection:String(i)},classList:{toggle(){}},setAttribute(){},removeAttribute(){},addEventListener(_,fn){this.click=fn;}}));
 const panels=Array.from({length:3},(_,i)=>({dataset:{ldsPanel:String(i)}}));
 bindLdsWorkspace({querySelectorAll:q=>q.includes('section')?buttons:panels});
 assert.deepEqual(panels.map(p=>p.hidden),[false,true,true]);
 buttons[2].click();
 assert.deepEqual(panels.map(p=>p.hidden),[true,true,false]);
});
test('LDS has its own administrator-only sidebar route',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 assert.match(html,/href="#lds" data-view="lds"/);
 assert.match(app,/if\(view==='kubernetes'\|\|view==='lds'\)return false/);
 assert.match(app,/state\.view === 'lds' \? renderLdsWorkspace/);
 assert.match(app,/bindLdsWorkspace\(content\)/);
});
