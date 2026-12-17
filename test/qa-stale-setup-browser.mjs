import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {hashPassword} from '../src/auth.mjs';

const dir=process.env.SETUP_QA_DIR;
assert.ok(dir?.startsWith('/tmp/lightnas-setup-'));
const state=join(dir,'state.json');
const password='fixture-admin-password-17';
await writeFile(state,JSON.stringify({config:{deviceName:'SetupFixture',username:'owner',passwordHash:await hashPassword(password),timezone:'UTC',totpEnabled:false}}));
const base='https://127.0.0.1:34444';
const app=spawn(process.execPath,['src/server.mjs'],{env:{...process.env,NAS_HOST:'127.0.0.1',NAS_PORT:'34444',NAS_DATA_FILE:state,
 LIGHTNAS_TLS_CERT_FILE:join(dir,'cert.pem'),LIGHTNAS_TLS_KEY_FILE:join(dir,'key.pem'),
 LIGHTNAS_MIGRATION_RESUME_DIR:join(dir,'resumes'),LIGHTNAS_CATALOG_CACHE_DIR:join(dir,'catalog'),
 LIGHTNAS_STORAGE_AGENT_SOCKET:join(dir,'no-storage-agent.sock')},stdio:['ignore','pipe','inherit']});
let browser;
try {
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('HTTPS startup timed out')),20000);
  app.stdout.on('data',chunk=>{if(chunk.toString().includes(base)){clearTimeout(timer);resolve();}});
  app.once('exit',code=>{clearTimeout(timer);reject(Error('app exited '+code));});
 });
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage({ignoreHTTPSErrors:true});
 const runtimeErrors=[];
 page.on('pageerror',e=>runtimeErrors.push(e.message));
 // Simulate the old tab's status only; the actual setup POST and Login POST
 // still reach the exact production HTTPS handler and credential validation.
 await page.route('**/api/status',route=>route.fulfill({json:{setupRequired:true}}),{times:1});
 await page.goto(base);
 await page.evaluate(()=>{window.staleSetupSentinel='same document';});
 const setup=page.locator('#setup-form');
 await setup.waitFor({state:'visible'});
 const fields={deviceName:'TemporarySetup',timezone:'UTC',username:'newuser',
               password:'unsaved-password-16',confirmPassword:'unsaved-password-16'};
 for(const [name,value] of Object.entries(fields)){
  const field=setup.locator(`input[name="${name}"]`);
  if(await field.count())await field.fill(value);
 }
 // A different conflict must not leave setup or clear fields.
 await page.route('**/api/setup',route=>route.fulfill({status:409,json:{error:'Other setup conflict.'}}),{times:1});
 await setup.locator('button[type="submit"]').click();
 await page.waitForFunction(()=>document.querySelector('#setup-form .form-error')?.textContent==='Other setup conflict.');
 assert.equal(await setup.locator('[name=password]').inputValue(),'unsaved-password-16');
 const post=page.waitForResponse(r=>r.url()===base+'/api/setup'&&r.request().method()==='POST');
 await setup.locator('button[type="submit"]').click();
 const conflict=await post; assert.equal(conflict.status(),409);
 assert.deepEqual(await conflict.json(),{error:'This appliance is already configured.'});
 await setup.waitFor({state:'hidden'});
 const login=page.locator('#login-form');
 await login.waitFor({state:'visible'});
 const notice=login.getByRole('status').filter({hasText:'Setup is complete.'});
 await notice.waitFor({state:'visible'});
 assert.equal(await notice.textContent(),'Setup is complete. Sign in with the administrator username and password you already set.');
 assert.equal(await setup.locator('[name=password]').inputValue(),'');
 assert.equal(await setup.locator('[name=confirmPassword]').inputValue(),'');
 assert.equal(await login.locator('[name=password]').inputValue(),'');
 assert.equal(await login.locator('.form-error').textContent(),'');
 assert.equal(await page.evaluate(()=>window.staleSetupSentinel),'same document');
 const username=login.locator('[name=username]');
 await page.waitForFunction(()=>document.activeElement===document.querySelector('#login-form [name=username]'));
 assert.equal(await username.getAttribute('aria-describedby'),'login-setup-notice');
 console.log('PASS real setup 409 swaps to accessible Sign In without reload or credential carryover; unrelated 409 stays in setup');
 await username.fill('owner');
 await login.locator('[name=password]').fill(password);
 const loginPost=page.waitForResponse(r=>r.url()===base+'/api/login'&&r.request().method()==='POST');
 await login.locator('button[type="submit"]').click();
 assert.equal((await loginPost).status(),200);
 await page.locator('#console').waitFor({state:'visible'});
 assert.equal(await page.evaluate(()=>window.staleSetupSentinel),'same document');
 assert.deepEqual(runtimeErrors,[]);
 console.log('PASS ordinary existing administrator sign-in and visible console over loopback HTTPS');
} finally {
 await browser?.close();
 app.kill();
}
