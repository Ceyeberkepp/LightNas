const { contextBridge,ipcRenderer }=require('electron');
const call=(action,...args)=>ipcRenderer.invoke('lightnas:desktop',action,...args);
contextBridge.exposeInMainWorld('lightnasDesktop',Object.freeze({
  status:()=>call('status'),
  configure:(origin,share,usePrivateCertificate)=>call('configure',origin,share,usePrivateCertificate===true),
  begin:allowUploads=>call('begin',allowUploads===true),
  approve:id=>call('approve',id),
  remember:()=>call('remember'),
  forget:()=>call('forget'),
  folder:()=>call('folder'),
  openFolder:()=>call('openFolder'),
  review:id=>call('review',id),
  reviewLocal:id=>call('reviewLocal',id),
  start:()=>call('start'),
  stop:()=>call('stop'),
}));
