import { app } from 'electron';
import { join } from 'node:path';
import { openDesktopWindow } from './open-window.mjs';
app.setName("LightNAS Desktop Preview");
app.setPath("userData",join(app.getPath("appData"),"LightNAS Desktop Preview"));

export const desktopReady=app.whenReady().then(()=>openDesktopWindow());

void desktopReady.catch(()=>{
  console.error("LightNAS Desktop could not open its window.");
  app.exit(1);
});
