import {windows11LabCommands} from './windows11-setup.js';
const dialog=document.querySelector('#win11-dialog');
const commands=document.querySelector('#win11-commands');
commands.value=windows11LabCommands.join('\r\n');
document.querySelector('#win11-help').addEventListener('click',()=>dialog.showModal());
document.querySelector('#win11-close').addEventListener('click',()=>dialog.close());
document.querySelector('#win11-use-paste').addEventListener('click',()=>{
  dialog.close();
  document.dispatchEvent(new CustomEvent('lightnas-vm-paste',{detail:{text:commands.value}}));
});
document.querySelector('#win11-copy').addEventListener('click',async()=>{
  const status=document.querySelector('#win11-copy-status');
  try{await navigator.clipboard.writeText(commands.value);status.textContent='Copied. VNC guest clipboard paste may not be available in WinPE.';}
  catch{commands.select();status.textContent='Commands selected. Press Ctrl+C to copy.';}
});
