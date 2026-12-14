import assert from 'node:assert/strict';
import test from 'node:test';
import { registerDesktopBridge } from '../desktop/window/bridge.mjs';

const page='file:///app/desktop/window/index.html';
function harness(controller,confirmUploads) {
  const frame={url:page}, sender={mainFrame:frame};
  const event={sender,senderFrame:frame};
  let call;
  registerDesktopBridge({handle:(name,callback)=>{assert.equal(name,'lightnas:desktop');call=callback;}},
    {webContents:sender},page,controller,confirmUploads);
  return {event,call,frame};
}

test('preview is disconnected and cannot run commands without test connection settings',async()=>{
  const {event,call}=harness();
  assert.deepEqual(await call(event,'status'),{value:{unconfigured:true}});
  assert.deepEqual(await call(event,'start'),{error:'Action unavailable.'});
});

test('desktop bridge only accepts its own top-level local view and allowlisted commands',async()=>{
  const calls=[];
  const {event,call,frame}=harness({beginPairing:mode=>{calls.push(mode);return {challenge:'public'};}});
  assert.deepEqual(await call({...event,sender:{}},'begin'),{error:'Request not allowed.'});
  assert.deepEqual(await call({...event,senderFrame:{url:page}},'begin'),{error:'Request not allowed.'});
  frame.url='https://outside.invalid/';
  assert.deepEqual(await call(event,'begin'),{error:'Request not allowed.'});
  frame.url=page;
  assert.deepEqual(await call(event,'begin','yes'),{error:'Action unavailable.'});
  assert.deepEqual(await call(event,'folder','/etc'),{error:'Action unavailable.'});
  assert.deepEqual(await call(event,'openFolder','/etc'),{error:'Action unavailable.'});
  assert.deepEqual(await call(event,'constructor'),{error:'Action unavailable.'});
  assert.deepEqual(await call(event,'begin',false),{value:{challenge:'public'}});
  assert.deepEqual(calls,[false]);
});

test('approval is validated and main process error details are not sent to the window',async()=>{
  const approved=[];
  const {event,call}=harness({completePairing:id=>{approved.push(id);throw new Error('private diagnostic');}});
  const id='12345678-1234-1234-1234-123456789abc';
  const message={error:'Could not complete that step. Check the approval or folder and try again.'};
  assert.deepEqual(await call(event,'approve','not-a-uuid'),message);
  assert.equal(approved.length,0);
  assert.deepEqual(await call(event,'approve',id),message);
  assert.deepEqual(approved,[id]);
});

test('uploads require main-process confirmation and duplicate pairing waits for the prompt',async()=>{
  let resolvePrompt;
  const active=[];
  const {event,call}=harness({
    status:()=>({paired:false}),
    beginPairing:mode=>{active.push(mode);return {allowUploads:mode};},
  },()=>new Promise(resolve=>{resolvePrompt=resolve;}));
  const denied=call(event,'begin',true);
  assert.ok((await call(event,'begin',false)).error);
  resolvePrompt(false);
  assert.deepEqual(await denied,{value:null});
  assert.deepEqual(active,[]);

  const accepted=call(event,'begin',true);
  resolvePrompt(true);
  assert.deepEqual(await accepted,{value:{allowUploads:true}});
  assert.deepEqual(active,[true]);
});
