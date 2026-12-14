import { app,BrowserWindow,dialog,ipcMain,shell } from 'electron';
import { mkdir,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopAppController } from '../app-controller.mjs';
import { registerDesktopBridge } from './bridge.mjs';

// Options are main-process dependencies, never passed through IPC.
export async function openDesktopWindow({storageRoot=app.getPath('userData'),pickDirectory,confirmUploads,revealDirectory,pickReviewDirectory}={}) {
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

  const {LIGHTNAS_DESKTOP_ORIGIN:origin,LIGHTNAS_DESKTOP_SHARE:expectedIdentity,
    LIGHTNAS_DESKTOP_DEVICE:deviceId,LIGHTNAS_DESKTOP_CA:caFile}=process.env;
  let controller;
  if (origin && expectedIdentity && deviceId) {
    try {
      const stateDirectory=join(storageRoot,'sync-state');
      const stagingDirectory=join(storageRoot,'sync-staging');
      await Promise.all([stateDirectory,stagingDirectory].map(path=>mkdir(path,{recursive:true,mode:0o700})));
      const ca=caFile?await readFile(caFile):undefined;
      controller=createDesktopAppController({origin,expectedIdentity,deviceId,ca,stateDirectory,stagingDirectory,
        revealDirectory:revealDirectory??(async folder=>{
          if (await shell.openPath(folder)) throw new Error('Could not open the folder.');
        }),
        pickReviewDirectory:pickReviewDirectory??(async()=>{
          const result=await dialog.showOpenDialog(win,{title:'Choose a separate folder for the NAS review copy',
            properties:['openDirectory']});
          return result.canceled?null:result.filePaths[0];
        }),
        pickDirectory:pickDirectory??(async()=>{
          const result=await dialog.showOpenDialog(win,{title:'Choose your LightNAS folder',properties:['openDirectory']});
          return result.canceled?null:result.filePaths[0];
        }),
      });
    } catch {
      console.error('LightNAS Desktop could not load the test connection configuration.');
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
  }));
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
