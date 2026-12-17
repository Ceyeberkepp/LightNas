import { randomUUID, X509Certificate } from 'node:crypto';
import { app,BrowserWindow,dialog,ipcMain,safeStorage,shell } from 'electron';
import { lstat,mkdir,open,readFile,realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopAppController } from '../app-controller.mjs';
import { createDesktopPairingVault, discoverDesktopPairingConnection } from '../pairing-vault.mjs';
import { registerDesktopBridge } from './bridge.mjs';

async function readConnectionCertificate(path) {
  const maxBytes=32*1024;
  const info=await lstat(path);
  if (!info.isFile() || info.size>maxBytes) throw new Error('Invalid NAS public certificate.');
  const handle=await open(path,'r');
  try {
    const found=await handle.stat();
    if (!found.isFile() || found.dev!==info.dev || found.ino!==info.ino || found.size!==info.size) {
      throw new Error('Certificate changed while opening.');
    }
    const buffer=Buffer.alloc(maxBytes+1);
    const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
    const value=buffer.subarray(0,bytesRead).toString('ascii').trim();
    if (bytesRead!==info.size || !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+\/=\r\n]+\r?\n-----END CERTIFICATE-----$/.test(value)) {
      throw new Error('Choose one public certificate in PEM format.');
    }
    const certificate=new X509Certificate(value);
    if (Date.parse(certificate.validFrom)>Date.now() || Date.parse(certificate.validTo)<=Date.now()) {
      throw new Error('NAS public certificate is not currently valid.');
    }
    return certificate;
  } finally { await handle.close(); }
}

// Options are main-process dependencies, never passed through IPC.
export async function openDesktopWindow({storageRoot=app.getPath('userData'),pickDirectory,confirmUploads,revealDirectory,pickReviewDirectory,confirmConnection,pickConnectionCertificate,previewManualReviewStatus=false}={}) {
  const page=new URL('./index.html',import.meta.url).href;
  const win=new BrowserWindow({
    title:'LightNAS Desktop',width:720,height:760,minWidth:420,minHeight:570,show:false,
    icon:fileURLToPath(new URL('../../public/assets/lightnas-logo.png',import.meta.url)),
    webPreferences:{preload:fileURLToPath(new URL('./preload.cjs',import.meta.url)),
      sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false,devTools:false},
  });
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  for (const name of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview']) {
    win.webContents.on(name,event=>event.preventDefault());
  }
  win.webContents.session.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false));
  win.webContents.session.setPermissionCheckHandler(()=>false);

  const {LIGHTNAS_DESKTOP_ORIGIN:devOrigin,LIGHTNAS_DESKTOP_SHARE:devIdentity,
    LIGHTNAS_DESKTOP_DEVICE:deviceId,LIGHTNAS_DESKTOP_CA:caFile}=process.env;
  let controller, pairingWarning, origin=devOrigin, expectedIdentity=devIdentity;
  const protectedConnectionDir=join(storageRoot,'remembered-connection');
  async function prepare({origin,expectedIdentity,deviceId,ca,allowVault=false,discoverable=false}) {
    const stateDirectory=join(storageRoot,'sync-state');
    const stagingDirectory=join(storageRoot,'sync-staging');
    await Promise.all([stateDirectory,stagingDirectory].map(path=>mkdir(path,{recursive:true,mode:0o700})));
    let pairingVault;
    if (allowVault && ['win32','darwin'].includes(process.platform)) {
      try {
        const vaultDirectory=discoverable?protectedConnectionDir:join(stateDirectory,'protected-pairing');
        await mkdir(vaultDirectory,{recursive:true,mode:0o700});
        if (!(await lstat(vaultDirectory)).isDirectory() || !(await lstat(stateDirectory)).isDirectory()) {
          throw new Error('Invalid protected pairing location.');
        }
        pairingVault=createDesktopPairingVault({directory:await realpath(vaultDirectory),origin,
          identity:expectedIdentity,deviceId,ca,safeStorage,discoverable});
      } catch { pairingWarning='Protected pairing storage is unavailable. Pairing is for this session only.'; }
    }
    const next=createDesktopAppController({origin,expectedIdentity,deviceId,ca,stateDirectory,stagingDirectory,privateStorageRoot:storageRoot,pairingVault,
      previewManualReviewStatus:previewManualReviewStatus===true,
      revealDirectory:revealDirectory??(async folder=>{
        if (await shell.openPath(folder)) throw new Error('Could not open the folder.');
      }),
      pickReviewDirectory:pickReviewDirectory??(async()=>{
        const result=await dialog.showOpenDialog(win,{title:'Choose a separate folder for the review copy',
          properties:['openDirectory']});
        return result.canceled?null:result.filePaths[0];
      }),
      pickDirectory:pickDirectory??(async()=>{
        const result=await dialog.showOpenDialog(win,{title:'Choose your LightNAS folder',properties:['openDirectory']});
        return result.canceled?null:result.filePaths[0];
      }),
    });
    if (pairingVault) {
      try { await next.restorePairing(); }
      catch (error) {
        pairingWarning=error.code==='DESKTOP_VAULT_UNAVAILABLE'
          ? 'Protected pairing storage is unavailable. Pairing is for this session only.'
          : 'Saved pairing could not be opened. Forget it on this computer or pair for this session.';
      }
    }
    return next;
  }
  if (origin && expectedIdentity && deviceId) {
    try {
      controller=await prepare({origin,expectedIdentity,deviceId,ca:caFile?await readFile(caFile):undefined,allowVault:true});
    } catch { console.error('LightNAS Desktop could not load the test connection configuration.'); }
  }
  if (!controller && ['win32','darwin'].includes(process.platform)) {
    try {
      const saved=await discoverDesktopPairingConnection({directory:protectedConnectionDir,safeStorage});
      if (saved) {
        controller=await prepare({...saved,allowVault:true,discoverable:true});
        ({origin,expectedIdentity}=saved);
      }
    } catch (error) {
      if (error.code!=='ENOENT') pairingWarning='The saved connection could not be opened.';
    }
  }
  registerDesktopBridge(ipcMain,win,page,controller,confirmUploads??(async()=>{
    const {response}=await dialog.showMessageBox(win,{
      type:'question',title:'Allow new-file uploads?',
      message:'Allow this computer to send new files to LightNAS?',
      detail:`Destination: ${origin} (share ${expectedIdentity}).\nOnly new files in the folder you choose will be uploaded. The NAS must also approve uploads.`,
      buttons:['Keep uploads off','Allow new-file uploads'],defaultId:0,cancelId:0,noLink:true,
    });
    return response===1;
  }),{
    pairingWarning:()=>pairingWarning,
    confirmRemember:async()=>{
      const {response}=await dialog.showMessageBox(win,{type:'question',title:'Remember this device?',
        message:'Save this pairing and the folder you choose on this computer?',
        detail:'LightNAS will use this computer’s protected storage. Sync will still be stopped when you reopen the app.',
        buttons:['Keep for this session','Remember device'],defaultId:0,cancelId:0,noLink:true});
      return response===1;
    },
    confirmForget:async()=>{
      const {response}=await dialog.showMessageBox(win,{type:'question',title:'Forget this pairing?',
        message:'Remove this pairing from this computer?',
        detail:'Your files will stay. To revoke the device’s access, remove it from the LightNAS server as well.',
        buttons:['Cancel','Forget pairing'],defaultId:0,cancelId:0,noLink:true});
      return response===1;
    },
    onForgot:()=>{ pairingWarning=undefined; },
  },async (profile,usePrivateCertificate)=>{
    let certificate;
    if (usePrivateCertificate) {
      const pick=pickConnectionCertificate??(async()=>{
        const selection=await dialog.showOpenDialog(win,{title:'Choose the NAS public certificate',
          filters:[{name:'PEM certificates',extensions:['pem','crt','cer']}],properties:['openFile']});
        return selection.canceled?null:selection.filePaths[0];
      });
      const path=await pick();
      if (!path || win.isDestroyed()) return null;
      certificate=await readConnectionCertificate(path);
      if (win.isDestroyed()) return null;
    }
    const ask=confirmConnection??(async()=>{
      const {response}=await dialog.showMessageBox(win,{
        type:'question',title:'Connect to LightNAS?',
        message:'Use this NAS and share?',
        detail:`NAS: ${profile.origin}\nShare ID: ${profile.expectedIdentity}\n${certificate?'Compare this SHA-256 fingerprint with the one from your NAS administrator before continuing:\n'+certificate.fingerprint256:'The server must use a trusted HTTPS certificate.'}\nNo files sync until you pair and start sync.`,
        buttons:['Cancel','Use this connection'],defaultId:0,cancelId:0,noLink:true,
      });
      return response===1;
    });
    if (await ask(profile,certificate?.fingerprint256)!==true || win.isDestroyed()) return null;
    pairingWarning=undefined;
    const next=await prepare({...profile,deviceId:randomUUID(),ca:certificate?.toString(),allowVault:true,discoverable:true});
    if (win.isDestroyed()) return null;
    ({origin,expectedIdentity}=profile);
    controller=next;
    return next;
  });
  let closing=false;
  win.on('close',event=>{
    if (!controller || closing) return;
    event.preventDefault();
    void controller.stop().finally(()=>{ closing=true; win.close(); });
  });
  app.on('window-all-closed',()=>app.quit());
  win.once('ready-to-show',()=>win.show());
  await win.loadURL(page);
  return win;
}
