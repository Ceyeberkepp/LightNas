import {access,mkdtemp,writeFile,rm,copyFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {windows11LabCommands} from '../public/windows11-setup.js';

const execute=promisify(execFile);
export function windows11Mode(request,iso){
  const requested=String(request||'auto');
  if(!['auto','windows11','lab','generic'].includes(requested))
    throw Object.assign(Error('Invalid Windows installation profile.'),{status:400});
  if(requested==='generic')return 'generic';
  if(requested==='windows11'||requested==='lab'){
    if(!iso)throw Object.assign(Error('Select a Windows 11 installer ISO first.'),{status:400});
    return requested;
  }
  return /(?:windows|win)[-_. ]?11(?:[^0-9]|$)/i.test(String(iso||''))?'windows11':'generic';
}

export function validateWindows11Resources(mode,{memory,minimum,cpus,disk}){
  if(mode==='windows11'&&(memory<4096||minimum<4096||cpus<2||disk<64))
    throw Object.assign(Error('Windows 11 requires at least 4096 MiB fixed/minimum RAM, 2 vCPUs and a 64 GiB virtual disk. Increase resources or explicitly select unsupported lab installation.'),{status:400});
}
const pairs=[
  ['/usr/share/OVMF/OVMF_CODE_4M.secboot.fd','/usr/share/OVMF/OVMF_VARS_4M.ms.fd'],
  ['/usr/share/OVMF/OVMF_CODE.secboot.fd','/usr/share/OVMF/OVMF_VARS.ms.fd'],
  ['/usr/share/edk2/ovmf/OVMF_CODE.secboot.fd','/usr/share/edk2/ovmf/OVMF_VARS.secboot.fd']
];
export async function secureWindowsFirmware({readable=access,arch=process.arch}={}){
  if(arch!=='x64')return null;
  for(const [code,vars] of pairs){
    try{await Promise.all([readable(code,constants.R_OK),readable(vars,constants.R_OK)]);return {code,vars};}catch{}
  }
  return null;
}
export function windows11HardwareArgs(pair,hasIso){
  return ['--machine','q35','--features','smm=on','--tpm','emulator,model=tpm-crb,version=2.0',
    '--boot',`${hasIso?'cdrom,hd':'hd'},menu=on,loader=${pair.code},loader_ro=yes,loader_type=pflash,loader_secure=yes,nvram_template=${pair.vars}`];
}
export function windows11AnswerFile(){
  const commands=windows11LabCommands.map((cmd,i)=>`        <RunSynchronousCommand wcm:action="add"><Order>${i+1}</Order><Path>${cmd}</Path></RunSynchronousCommand>`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<unattend xmlns="urn:schemas-microsoft-com:unattend" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State">
  <settings pass="windowsPE">
    <component name="Microsoft-Windows-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <RunSynchronous>
${commands}
      </RunSynchronous>
    </component>
  </settings>
</unattend>
`;
}
export async function prepareWindows11LabIso(directory,{run=execute}={}){
  const temp=await mkdtemp(join(tmpdir(),'lightnas-win11-'));
  const destination=join(directory,'lightnas-win11-lab.iso');
  try{
    const content=join(temp,'Autounattend.xml');
    await writeFile(content,windows11AnswerFile(),{mode:0o600});
    const built=join(temp,'compatibility.iso');
    await run('xorriso',['-as','mkisofs','-J','-R','-V','LIGHTNAS_WIN11','-o',built,'-graft-points',`Autounattend.xml=${content}`],{timeout:30000,maxBuffer:1024*1024});
    await copyFile(built,destination,constants.COPYFILE_EXCL);
    return destination;
  }catch(error){
    throw Object.assign(Error('Unable to create Windows 11 lab compatibility media. Install xorriso and retry. '+String(error.stderr||error.message).slice(0,200)),{status:409});
  }finally{
    await rm(temp,{recursive:true,force:true});
  }
}
