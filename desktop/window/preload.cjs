const { contextBridge,ipcRenderer }=require('electron');
const call=(action,...args)=>ipcRenderer.invoke('lightnas:desktop',action,...args);
contextBridge.exposeInMainWorld('lightnasDesktop',Object.freeze({
  status:()=>call('status'),
  begin:()=>call('begin'),
  approve:id=>call('approve',id),
  folder:()=>call('folder'),
  start:()=>call('start'),
  stop:()=>call('stop'),
}));
