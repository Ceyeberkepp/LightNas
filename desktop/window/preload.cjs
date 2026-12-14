const { contextBridge,ipcRenderer }=require('electron');
const call=(action,...args)=>ipcRenderer.invoke('lightnas:desktop',action,...args);
contextBridge.exposeInMainWorld('lightnasDesktop',Object.freeze({
  status:()=>call('status'),
  begin:allowUploads=>call('begin',allowUploads===true),
  approve:id=>call('approve',id),
  folder:()=>call('folder'),
  openFolder:()=>call('openFolder'),
  start:()=>call('start'),
  stop:()=>call('stop'),
}));
