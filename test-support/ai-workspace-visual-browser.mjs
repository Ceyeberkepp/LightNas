// True appliance UI in disposable storage; no AI requests are sent.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
const root=await mkdtemp(join(tmpdir(),'ln-ai-layout-'));
process.env.NAS_DATA_FILE=join(root,'state.json');
let server,browser;
try{
  const {createServer}=await import('../src/server.mjs');
  server=createServer();
  await once(server.listen(0,'127.0.0.1'),'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch();
  const desktop=await browser.newPage({viewport:{width:1440,height:900}});
  const result=await desktop.request.post(origin+'/api/setup',{headers:{'X-LightNAS-Request':'1'},
    data:{deviceName:'layout-fixture',username:'owner',password:'Ai-fixture-24!',timezone:'UTC'}});
  assert.equal(result.status(),201);
  let aiCalls=0;
  await desktop.route('**/api/ai/**',route=>{aiCalls++;return route.abort();});
  const fit=async width=>{
    await desktop.setViewportSize({width,height:900});
    const shell=desktop.locator('#content[data-current-view="ai"] .ai-workspace-v2');
    await shell.waitFor();
    await shell.getByRole('button',{name:'Send'}).waitFor();
    await shell.getByRole('textbox',{name:'Message LightNAS Assistant'}).waitFor();
    const current=await shell.evaluate(root=>{
      const link=document.querySelector('link[href="/ai-workspace-polish.css"]');
      const size=()=>root.getBoundingClientRect();
      const after=size(),shadow=getComputedStyle(root).boxShadow;
      link.disabled=true;
      const before=size(),oldShadow=getComputedStyle(root).boxShadow;
      link.disabled=false;
      return {before:before.width,after:after.width,x:after.x,right:after.right,shadow,oldShadow,
        scroll:document.documentElement.scrollWidth,viewport:innerWidth};
    });
    assert.ok(Math.abs(current.before-current.after)<1);
    assert.notEqual(current.shadow,current.oldShadow);
    assert.ok(current.x>=0&&current.right<=width+1,JSON.stringify(current));
    assert.ok(current.scroll<=current.viewport+1,JSON.stringify(current));
  };
  await desktop.goto(origin+'/#ai');
  await fit(1440);
  await fit(390);
  await desktop.goto(origin+'/#home');
  assert.equal(await desktop.locator('#content[data-current-view="home"] .ai-workspace-v2').count(),0);
  assert.equal(aiCalls,0);
  console.log('PASS: real AI page fits desktop and phone, keeps original width and controls, and applies a scoped shadow without AI calls.');
}finally{
  await browser?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true});
}