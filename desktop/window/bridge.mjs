const guid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

// No generic dispatch, renderer-supplied connection settings, or local paths.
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
    ['start',()=>controller.start()],
    ['stop',()=>controller.stop()],
  ]);
}

export function registerDesktopBridge(ipc,window,page,controller,confirmUploads,pairing) {
  const commands=desktopCommands(controller,confirmUploads,pairing);
  ipc.handle('lightnas:desktop',async (event,action,...args)=>{
    if (event.sender!==window.webContents || !event.senderFrame ||
        event.senderFrame!==event.sender.mainFrame || event.senderFrame.url!==page) {
      return {error:'Request not allowed.'};
    }
    const run=commands.get(action);
    const validArgs=action==='begin'?args.length===1 && typeof args[0]==='boolean':
      args.length===(['approve','review'].includes(action)?1:0);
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
