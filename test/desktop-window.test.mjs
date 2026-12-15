import assert from 'node:assert/strict';
import test from 'node:test';
import { registerDesktopBridge } from '../desktop/window/bridge.mjs';

const page='file:///app/desktop/window/index.html';
function harness(controller,confirmUploads,pairing,configure) {
  const frame={url:page}, sender={mainFrame:frame};
  const event={sender,senderFrame:frame};
  let call;
  registerDesktopBridge({handle:(name,callback)=>{assert.equal(name,'lightnas:desktop');call=callback;}},
    {webContents:sender},page,controller,confirmUploads,pairing,configure);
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

test('the local view can ask to remember or forget, but cannot supply credentials or confirm its own dialogs',async()=>{
  const changes=[];
  let remember=false,forget=false,warning='Saved pairing could not be opened.';
  const {call,event}=harness({
    status:()=>({paired:true,remembered:false}),
    rememberPairing:async confirm=>{if (await confirm()) changes.push('save'); return {paired:true};},
    forgetPairing:async confirm=>{if (await confirm()) changes.push('forget'); return {paired:false};},
  },undefined,{confirmRemember:async()=>remember,confirmForget:async()=>forget,
    pairingWarning:()=>warning,onForgot:()=>{warning=undefined;}});
  assert.equal((await call(event,'status')).value.pairingWarning,warning);
  assert.deepEqual(await call(event,'remember','credential'),{error:'Action unavailable.'});
  assert.deepEqual(await call(event,'forget',true),{error:'Action unavailable.'});
  await call(event,'remember');
  await call(event,'forget');
  assert.deepEqual(changes,[]);
  assert.ok(warning);
  remember=forget=true;
  await call(event,'remember');
  await call(event,'forget');
  assert.deepEqual(changes,['save','forget']);
  assert.equal((await call(event,'status')).value.pairingWarning,undefined);
});

test('first-run setup accepts only a bare HTTPS origin and an exact share ID before confirmation',async()=>{
  let requested, resolveSetup;
  const {event,call,frame}=harness(undefined,undefined,undefined,profile=>{
    requested=profile;
    return new Promise(resolve=>{resolveSetup=resolve;});
  });
  for (const invalid of ['http://nas.test','https://nas.test/private','https://nas.test/?key=x',
    'https://nas.test/#x','https://user:secret@nas.test','https://nas.test/a/../','https://nas.test\\other']) {
    assert.ok((await call(event,'configure',invalid,'share-01')).error,invalid);
  }
  assert.ok((await call(event,'configure','https://nas.test','a b')).error);
  assert.ok((await call(event,'configure','https://nas.test','share-01','override')).error);
  frame.url='https://outside.test/';
  assert.ok((await call(event,'configure','https://nas.test','share-01')).error);
  frame.url=page;
  assert.equal(requested,undefined);

  const denied=call(event,'configure',' https://NAS.test:9443/ ','share-01');
  assert.deepEqual(requested,{origin:'https://nas.test:9443',expectedIdentity:'share-01'});
  assert.ok((await call(event,'configure','https://other.test','other')).error);
  assert.ok((await call(event,'begin',false)).error);
  resolveSetup(null);
  assert.deepEqual(await denied,{value:null});
  assert.deepEqual(await call(event,'status'),{value:{unconfigured:true}});

  const accepted=call(event,'configure','https://nas.test','share-01');
  resolveSetup({status:()=>({paired:false}),beginPairing:allowUploads=>({allowUploads})});
  assert.deepEqual(await accepted,{value:{paired:false}});
  assert.deepEqual(await call(event,'begin',false),{value:{allowUploads:false}});
  assert.ok((await call(event,'configure','https://other.test','other')).error);
});
