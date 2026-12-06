import {lstat} from 'node:fs/promises';
import {join} from 'node:path';
const directory='/usr/share/lightnas/firmware/ovmf-x64-202608';
export async function brandedUefi({arch=process.arch, root=directory, stat=lstat}={}){
  if(arch!=='x64')return null;
  const code=join(root,'OVMF_CODE.fd'),vars=join(root,'OVMF_VARS.fd');
  try{
    const [dir,c,v]=await Promise.all([stat(root),stat(code),stat(vars)]);
    if(!dir.isDirectory()||!c.isFile()||!v.isFile()||
       [dir,c,v].some(item=>item.uid!==0||(item.mode&0o022)!==0)||
       c.size<=0||v.size<=0||c.size+v.size!==4*1024**2)return null;
    return {code,vars};
  }catch{return null;}
}
export function brandedBootArgument(pair,hasIso){
  return [hasIso?'cdrom':'hd',...(hasIso?['hd']:[]),'menu=on',
    `loader=${pair.code}`,'loader_ro=yes','loader_type=pflash',
    `nvram_template=${pair.vars}`,'loader_secure=no'].join(',');
}
