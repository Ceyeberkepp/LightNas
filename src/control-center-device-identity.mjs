import {generateKeyPairSync,createPrivateKey,createPublicKey,randomUUID} from 'node:crypto';
import {mkdir,open,link,unlink,lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';

async function readIdentity(path) {
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await file.stat();
    if(!stat.isFile() || stat.nlink!==1 || (stat.mode&0o077)!==0 || stat.uid!==process.getuid() || stat.size>4096) throw Error('Unsafe appliance identity file');
    const privateKey=createPrivateKey(await file.readFile('utf8'));
    if(privateKey.asymmetricKeyType!=='ed25519') throw Error('Invalid appliance identity key');
    const publicKey=createPublicKey(privateKey).export({format:'jwk'});
    return {privateKey,publicKey:publicKey.x};
  } finally {await file.close();}
}

async function checkDirectory(directory) {
  const dir=await lstat(directory);
  if(!dir.isDirectory() || (dir.mode&0o077)!==0 || dir.uid!==process.getuid()) throw Error('Unsafe appliance identity directory');
}

// A paid request must never silently generate a replacement identity.
export async function loadDeviceIdentity(directory='/var/lib/lightnas/device-identity') {
  await checkDirectory(directory);
  return readIdentity(join(directory,'device.pem'));
}

// Only call from trusted service configuration, never with a browser path.
// Existing keys are never rotated automatically, including malformed keys.
export async function loadOrCreateDeviceIdentity(directory='/var/lib/lightnas/device-identity') {
  await mkdir(directory,{recursive:true,mode:0o700});
  await checkDirectory(directory);
  const path=join(directory,'device.pem');
  try{return await readIdentity(path);}catch(error){if(error.code!=='ENOENT')throw error;}
  const {privateKey}=generateKeyPairSync('ed25519');
  const temp=join(directory,'.device-'+randomUUID());
  let created=false;
  try {
    const file=await open(temp,'wx',0o600);created=true;
    try{await file.writeFile(privateKey.export({type:'pkcs8',format:'pem'}));await file.sync();}finally{await file.close();}
    try{await link(temp,path);}catch(error){if(error.code!=='EEXIST')throw error;}
  } finally {if(created)await unlink(temp);}
  const parent=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try{await parent.sync();}finally{await parent.close();}
  // A concurrent publisher may briefly hold a second link; fail closed and
  // allow the next service tick to retry rather than replacing its identity.
  return readIdentity(path);
}
