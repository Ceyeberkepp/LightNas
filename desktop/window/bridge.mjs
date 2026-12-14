const guid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

// No generic dispatch, renderer-supplied connection settings, or local paths.
export function desktopCommands(controller) {
  return new Map([
    ['status',()=>controller?.status()??{unconfigured:true}],
    ['begin',()=>controller.beginPairing(false)],
    ['approve',id=>{
      if (typeof id!=='string' || !guid.test(id)) throw new Error('Enter the NAS approval ID.');
      return controller.completePairing(id);
    }],
    ['folder',()=>controller.chooseFolder()],
    ['start',()=>controller.start()],
    ['stop',()=>controller.stop()],
  ]);
}

export function registerDesktopBridge(ipc,window,page,controller) {
  const commands=desktopCommands(controller);
  ipc.handle('lightnas:desktop',async (event,action,...args)=>{
    if (event.sender!==window.webContents || !event.senderFrame ||
        event.senderFrame!==event.sender.mainFrame || event.senderFrame.url!==page) {
      return {error:'Request not allowed.'};
    }
    const run=commands.get(action);
    if (!run || args.length!==(action==='approve'?1:0) || (!controller && action!=='status')) {
      return {error:'Action unavailable.'};
    }
    try { return {value:await run(...args)}; }
    catch { return {error:'Could not complete that step. Check the approval or folder and try again.'}; }
  });
}
