// Disposable HTTPS appliance and synthetic, already extracted Takeout folders.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';

const blocked=process.argv.includes('--disabled') || process.argv.includes('--invalid-config');
const root=await mkdtemp(join(tmpdir(),'ln-takeout-https-ui-'));
let browser,server;
try{
  const parts=['001','002'].map(p=>join(root,p,'Takeout','Google Photos'));
  const pool=join(root,'pool'),destination=join(pool,'library');
  for(const dir of [...parts.map(part=>join(part,'Album')),destination]) await mkdir(dir,{recursive:true});
  for(const [i,name,bytes] of [[0,'same.jpg','same'],[1,'same.jpg','same'],[0,'collision.jpg','original'],
    [1,'collision.jpg','different'],[1,'part2.mp4','second part']]) await writeFile(join(parts[i],'Album',name),bytes);
  const key=join(root,'key.pem'),cert=join(root,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-keyout',key,'-out',cert],{stdio:'ignore'});
  process.env.NAS_DATA_FILE=join(root,'state.json');
  const {createServer}=await import('../src/server.mjs');
  server=createServer({tls:{key:await readFile(key),cert:await readFile(cert)},takeout:{env:{
    LIGHTNAS_TAKEOUT_ENABLE:process.argv.includes('--disabled')?'0':'1',
    LIGHTNAS_TAKEOUT_PARTS:JSON.stringify(process.argv.includes('--invalid-config')?[parts[0],parts[0]]:parts),
    LIGHTNAS_TAKEOUT_POOL:pool,LIGHTNAS_TAKEOUT_DESTINATION:destination,
  }}});
  await once(server.listen(0,'127.0.0.1'),'listening');
  const origin='https://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1440,height:900}});
  const setup=await page.request.post(origin+'/api/setup',{headers:{'X-LightNAS-Request':'1'},
    data:{deviceName:'takeout-https-fixture',username:'owner',password:'Takeout-fixture-24!',timezone:'UTC'}});
  assert.equal(setup.status(),201);
  await page.goto(origin+'/#files');
  await page.locator('[data-files-settings-tab]').click();
  const panel=page.locator('[data-takeout-import]');
  const assertHidden=async (...controls)=>{
    for(const control of controls){
      const element=panel.locator(`[data-takeout-${control}]`);
      assert.equal(await element.getAttribute('hidden'),'');
      assert.equal(await element.isVisible(),false,`Takeout ${control} marked hidden must not be painted`);
    }
  };
  if(blocked){
    await panel.getByRole('status').getByText(/Not configured/).waitFor();
    const rejected=await page.request.post(origin+'/api/photos/import/takeout/start',{
      headers:{'X-LightNAS-Request':'1'},data:{confirm:true}});
    assert.equal(rejected.status(),409);
    assert.doesNotMatch(await rejected.text(),/ln-takeout-https-ui|Takeout.*Google Photos/);
    assert.deepEqual(await readdir(destination),[]);
    assert.equal(await readFile(join(parts[0],'Album','collision.jpg'),'utf8'),'original');
    assert.equal(await readFile(join(parts[1],'Album','collision.jpg'),'utf8'),'different');
    console.log('PASS: unavailable import returns HTTP 409 and neither source nor destination changed.');
    await assertHidden('start','stop','counts','error');
  } else {
  const run=async (expected)=>{
    page.once('dialog',dialog=>dialog.accept());
    const response=page.waitForResponse(r=>r.url().endsWith('/api/photos/import/takeout/start'));
    await panel.getByRole('button',{name:'Start import'}).click();
    const accepted=await response;
    assert.equal(accepted.status(),202);
    assert.deepEqual(accepted.request().postDataJSON(),{confirm:true});
    await panel.getByText(expected,{exact:true}).waitFor();
    await panel.getByRole('button',{name:'Start import'}).waitFor();
    await assertHidden('stop','error');
  };
  await run('3 copied · 1 already present · 1 conflicts not overwritten · 0 skipped');
  await run('0 copied · 4 already present · 1 conflicts not overwritten · 0 skipped');
  assert.deepEqual((await readdir(join(destination,'Album'))).sort(),['collision.jpg','part2.mp4','same.jpg']);
  assert.equal(await readFile(join(destination,'Album','collision.jpg'),'utf8'),'original');
  assert.equal(await readFile(join(destination,'Album','part2.mp4'),'utf8'),'second part');
  assert.equal(await readFile(join(parts[1],'Album','collision.jpg'),'utf8'),'different');
  console.log('PASS: actual Files & media settings imports both local parts over HTTPS, skips identical bytes, preserves conflicting originals and reruns safely.');
  }
}finally{
  await browser?.close();
  if(server?.listening) await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true});
}
