import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {planVmTyping, typeVmText, MAX_PASTE_LENGTH, installVmPaste} from '../public/vm-console-paste.js';
import {windows11LabCommands} from '../public/windows11-setup.js';

test('WinPE registry commands use physical keys including Shift, underscore, backslash and Enter', () => {
  const text = windows11LabCommands.join('\r\n');
  const keys = planVmTyping(text, true);
  assert.equal(keys.filter(key => key.code === 'Enter').length, 2);
  assert.deepEqual(keys.find(key => key.keysym === 92), {keysym:92, code:'Backslash', shift:false});
  assert.deepEqual(keys.find(key => key.keysym === 95), {keysym:95, code:'Minus', shift:true});
  assert.deepEqual(keys.find(key => key.keysym === 72), {keysym:72, code:'KeyH', shift:true});
  assert.equal(keys.at(-1).code, 'KeyF');
});
test('all 95 printable ASCII characters have keyboard mappings', () => {
  const ascii = Array.from({length:95}, (_, i) => String.fromCharCode(i+32)).join('');
  assert.equal(planVmTyping(ascii).length, 95);
  assert.deepEqual(planVmTyping('!@0?')[0], {keysym:33, code:'Digit1', shift:true});
  assert.deepEqual(planVmTyping('!@0?')[3], {keysym:63, code:'Slash', shift:true});
});
test('unapproved Enter, unsupported keyboard characters, and oversize text fail before sending', async () => {
  for (const text of ['', 'a\nb', 'a\rb', 'é', 'a\tb', 'a\x1b', 'x'.repeat(MAX_PASTE_LENGTH+1)]) {
    let sent = 0;
    await assert.rejects(typeVmText({text, sendKey:()=>sent++, isActive:()=>true, pause:async()=>{}}));
    assert.equal(sent, 0);
  }
});
test('keyboard entry sends and releases exact key sequences without implicit final Enter', async () => {
  const calls = [];
  const result = await typeVmText({text:'A_\\\r\nb',allowEnter:true,sendKey:(...args)=>calls.push(args),isActive:()=>true,pause:async()=>{}});
  assert.deepEqual(result, {sent:5,total:5});
  assert.deepEqual(calls, [
    [0xffe1,'ShiftLeft',true],[65,'KeyA',true],[65,'KeyA',false],[0xffe1,'ShiftLeft',false],
    [0xffe1,'ShiftLeft',true],[95,'Minus',true],[95,'Minus',false],[0xffe1,'ShiftLeft',false],
    [92,'Backslash',true],[92,'Backslash',false],[0xff0d,'Enter',true],[0xff0d,'Enter',false],
    [98,'KeyB',true],[98,'KeyB',false]
  ]);
});
test('cancellation stops after a fully released key', async () => {
  const calls = [];
  let active = true;
  const result = await typeVmText({text:'Abc',sendKey:(...args)=>calls.push(args),isActive:()=>active,pause:async()=>{active=false}});
  assert.deepEqual(result, {sent:1,total:3});
  assert.deepEqual(calls.at(-1), [0xffe1,'ShiftLeft',false]);
  assert.equal(calls.length, 4);
});
test('failed shifted event still attempts to release the key and modifier', async () => {
  const calls = [];
  await assert.rejects(typeVmText({text:'A',isActive:()=>true,sendKey:(...args)=>{
    calls.push(args);
    if (args[1]==='KeyA' && args[2]) throw new Error('send failed');
  }}));
  assert.deepEqual(calls.slice(-2), [[65,'KeyA',false],[0xffe1,'ShiftLeft',false]]);
});

function fakeUi() {
  class Element extends EventTarget {
    value = ''; textContent = ''; disabled = false; checked = false; open = false;
    focus() {}
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event('close')); }
    click() { this.dispatchEvent(new Event('click')); }
  }
  const ids = ['paste-dialog','paste-input','paste-enter','paste-status','paste-type','paste-clipboard','paste-close','paste-read','paste-open'];
  const elements = Object.fromEntries(ids.map(id=>[id,new Element()]));
  const doc = new EventTarget();
  doc.getElementById = id => elements[id];
  return {doc,elements};
}
test('dialog enables only connected guests, validates multiline, and sends only on explicit request', async () => {
  const {doc,elements:e} = fakeUi();
  const calls = [];
  let active = null;
  const controller = installVmPaste({document:doc,getRfb:()=>active});
  assert.equal(e['paste-open'].disabled,true);
  active={sendKey:(...args)=>calls.push(args),clipboardPasteFrom:text=>calls.push(text),focus(){}};
  controller.update();
  e['paste-open'].click();
  e['paste-input'].value='a\nb';
  e['paste-type'].click();
  assert.match(e['paste-status'].textContent,/Enable line breaks/);
  assert.equal(calls.length,0);
  e['paste-enter'].checked=true;
  e['paste-type'].click();
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(e['paste-dialog'].open,false);
  assert.equal(e['paste-input'].value,'');
  assert.equal(calls.length,6);
  e['paste-open'].click();
  assert.equal(e['paste-enter'].checked,false);
  e['paste-input'].value='日本語';
  e['paste-clipboard'].click();
  assert.equal(calls.at(-1),'日本語');
  assert.equal(e['paste-input'].value,'');
});
test('disconnect does not send remaining text to a replacement console', async () => {
  const {doc,elements:e} = fakeUi();
  const calls=[], replacement=[];
  let active={sendKey:(...args)=>calls.push(args),focus(){}};
  const controller=installVmPaste({document:doc,getRfb:()=>active});
  e['paste-open'].click();
  e['paste-input'].value='abcd';
  e['paste-type'].click();
  active=null; controller.cancel(); controller.update();
  active={sendKey:(...args)=>replacement.push(args),focus(){}}; controller.update();
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(calls.length,2);
  assert.equal(replacement.length,0);
  assert.match(e['paste-status'].textContent,/Typing stopped/);
  assert.equal(e['paste-input'].value,'');
});
test('console removes Windows-specific help and guards focus during modal entry', async () => {
  const [html,vm,help]=await Promise.all(['vm-console.html','vm-console.js','windows11-console-help.js'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
  for (const id of ['paste-open','paste-dialog','paste-input','paste-enter','paste-type','paste-clipboard']) assert.ok(html.includes('id="'+id+'"'));
  assert.match(vm,/installVmPaste/);
  assert.match(vm,/!paste.open/);
  assert.match(vm,/paste.cancel\(\)/);
  assert.doesNotMatch(html,/id="win11-help"|id="win11-dialog"/);
  assert.match(vm,/paste.attach\(session\)/);
});

test('Ctrl+V uses direct keyboard input for a guest without clipboard support', async () => {
  const {doc,elements:e}=fakeUi();
  const target={}; doc.activeElement=target; doc.hasFocus=()=>true;
  const calls=[]; const session=new EventTarget();
  session.sendKey=(...args)=>calls.push(args); session.focus=()=>{};
  const controller=installVmPaste({document:doc,getRfb:()=>session,
    screen:{contains:x=>x===target},clipboard:()=>({readText:async()=> 'ab'})});
  controller.attach(session);
  const key=new Event('keydown',{cancelable:true});
  Object.defineProperties(key,{target:{value:target},key:{value:'v'},ctrlKey:{value:true}});
  doc.dispatchEvent(key);
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(key.defaultPrevented,true);
  assert.deepEqual(calls.filter(x=>x[2]===true),[[97,'KeyA',true],[98,'KeyB',true]]);
  assert.equal(e['paste-dialog'].open,false);
});
test('shortcut multiline text requires explicit approval and does not type Enter', async () => {
  const {doc,elements:e}=fakeUi();
  const target={}; doc.activeElement=target; doc.hasFocus=()=>true;
  const calls=[]; const session=new EventTarget(); session.sendKey=(...args)=>calls.push(args);
  installVmPaste({document:doc,getRfb:()=>session,screen:{contains:x=>x===target},
    clipboard:()=>({readText:async()=> 'a\nb'})});
  const key=new Event('keydown',{cancelable:true});
  Object.defineProperties(key,{target:{value:target},key:{value:'v'},ctrlKey:{value:true}});
  doc.dispatchEvent(key);
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(e['paste-dialog'].open,true);
  assert.equal(calls.some(x=>x[2]===true),false);
});
