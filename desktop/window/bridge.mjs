// A setup request names a server and share, never a credential, file, or trust override.
export function normalizeDesktopSetup(address,share) {
  if (typeof address!=='string' || address.length>1024 || typeof share!=='string' || share.length>512 ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(share.trim())) throw new Error('Invalid server or share.');
  const url=new URL(address.trim());
  if (url.protocol!=='https:' || url.href!==url.origin+'/' ||
      !/^https:\/\/[^/\\?#@]+\/?$/i.test(address.trim()) || /\s/.test(address.trim())) {
    throw new Error('Invalid HTTPS origin.');
  }
  return {origin:url.origin,expectedIdentity:share.trim()};
}

const guid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

// No generic dispatch, local paths, or renderer-supplied credentials.
export function desktopCommands(controller,confirmUploads=async()=>false,
  {confirmRemember,pairingWarning,confirmForget,onForgot}={}) {
  let confirming=false;
  async function begin(allowUploads=false) {
    if (typeof allowUploads!=='boolean' || confirming) throw new Error('Cannot begin pairing.');
    if (!allowUploads) return controller.beginPairing(false);
    if (controller.status().paired) throw new Error('Already paired.');
    confirming=true;
    try {
      if (await confirmUploads()!==true) return null;
      return controller.beginPairing(true);
    } finally { confirming=false; }
  }
  return new Map([
    ['status',()=>{
      const warning=pairingWarning?.();
      return controller ? {...controller.status(),...(warning?{pairingWarning:warning}:{})} : {unconfigured:true};
    }],
    ['remember',()=>controller.rememberPairing(confirmRemember)],
    ['forget',async()=>{
      let confirmed=false;
      const result=await controller.forgetPairing(async()=>{ confirmed=await confirmForget?.()===true; return confirmed; });
      if (confirmed) onForgot?.();
      return result;
    }],
    ['begin',begin],
    ['approve',id=>{
      if (typeof id!=='string' || !guid.test(id)) throw new Error('Enter the NAS approval ID.');
      return controller.completePairing(id);
    }],
    ['folder',()=>controller.chooseFolder()],
    ['openFolder',()=>controller.openFolder()],
    ['review',id=>{
      if (typeof id!=='string' || !guid.test(id)) throw new Error('Choose a listed NAS version.');
      return controller.saveReviewCopy(id);
    }],
    ['reviewLocal',id=>{
      if (typeof id!=='string' || !guid.test(id)) throw new Error('Choose a listed computer version.');
      return controller.saveReviewCopy(id,'computer');
    }],
    ['start',()=>controller.start()],
    ['stop',()=>controller.stop()],
  ]);
}

export function registerDesktopBridge(ipc,window,page,controller,confirmUploads,pairing,configure) {
  let commands=desktopCommands(controller,confirmUploads,pairing);
  let configuring=false;
  ipc.handle('lightnas:desktop',async (event,action,...args)=>{
    if (event.sender!==window.webContents || !event.senderFrame ||
        event.senderFrame!==event.sender.mainFrame || event.senderFrame.url!==page) {
      return {error:'Request not allowed.'};
    }
    if (action==='configure') {
      if (controller || configuring || !configure || (args.length!==2 && (args.length!==3 || typeof args[2]!=='boolean'))) return {error:'Action unavailable.'};
      configuring=true;
      try {
        const profile=normalizeDesktopSetup(args[0],args[1]);
        const next=await configure(profile,args[2]===true);
        if (!next) return {value:null};
        controller=next;
        commands=desktopCommands(controller,confirmUploads,pairing);
        return {value:controller.status()};
      } catch {
        return {error:'Could not set up this connection. Check the HTTPS address, share ID, and selected public certificate.'};
      } finally { configuring=false; }
    }
    const run=commands.get(action);
    const validArgs=action==='begin'?args.length===1 && typeof args[0]==='boolean':
      args.length===(['approve','review','reviewLocal'].includes(action)?1:0);
    if (!run || !validArgs || (!controller && action!=='status')) {
      return {error:'Action unavailable.'};
    }
    try { return {value:await run(...args)}; }
    catch {
      if (action==='remember') return {error:'Could not save the pairing in protected storage. You can still use it for this session.'};
      if (action==='forget') return {error:'Could not remove the saved pairing. It may still be on this computer.'};
      return {error:'Could not complete that step. Check the approval or folder and try again.'}; }
  });
}
