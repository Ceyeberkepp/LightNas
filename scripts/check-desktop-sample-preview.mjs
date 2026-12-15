#!/usr/bin/env node
// Read-only preflight for a disposable LightNAS Desktop trial. This script
// never starts the server, contacts a host, reads the private key, or writes.
import {constants} from 'node:fs';
import {lstat,open} from 'node:fs/promises';
import {X509Certificate} from 'node:crypto';
import {isIP} from 'node:net';
import {join} from 'node:path';
import {configureDesktopSamplePreview} from '../src/desktop-preview-config.mjs';

async function readBoundedPublicCertificate(path) {
  const max=64*1024;
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const info=await file.stat();
    if (!info.isFile() || info.size<1 || info.size>max) throw new Error('Invalid file.');
    const data=Buffer.alloc(max+1);
    const {bytesRead}=await file.read(data,0,data.length,0);
    if (bytesRead!==info.size) throw new Error('Certificate changed.');
    const pem=data.subarray(0,bytesRead).toString('ascii');
    if (!pem.startsWith('-----BEGIN CERTIFICATE-----')) throw new Error('Expected a public PEM certificate.');
    return new X509Certificate(pem);
  } finally { await file.close(); }
}

const env=process.env;
function stopped(message) {
  console.error('Desktop trial preflight: '+message);
  process.exitCode=1;
}

async function main() {
  if (env.LIGHTNAS_DESKTOP_SAMPLE_PREVIEW!=='1') return stopped('the sample preview is off. No configuration was changed.');
  if (!env.LIGHTNAS_TLS_CERT_FILE || !env.LIGHTNAS_TLS_KEY_FILE) {
    return stopped('set the test service’s existing HTTPS certificate and key paths; no private key is read.');
  }
  const checkOwner='desktop-preflight';
  let preview;
  try { preview=await configureDesktopSamplePreview({env,tls:true,isOwner:account=>account===checkOwner}); }
  catch { return stopped('check the bare HTTPS origin and the three private, service-owned preview folders.'); }

  let cert;
  try { cert=await readBoundedPublicCertificate(env.LIGHTNAS_TLS_CERT_FILE); }
  catch { return stopped('the configured public PEM certificate could not be read.'); }
  const host=new URL(preview.approvalOrigin).hostname.replace(/^\[|\]$/g,'');
  if (!(isIP(host) ? cert.checkIP(host) : cert.checkHost(host,{subject:'never'}))) {
    return stopped('the public certificate does not cover the selected HTTPS address.');
  }
  const now=Date.now();
  if (!Number.isFinite(Date.parse(cert.validFrom)) || !Number.isFinite(Date.parse(cert.validTo)) ||
      Date.parse(cert.validFrom)>now || Date.parse(cert.validTo)<=now) {
    return stopped('the public certificate is not currently valid.');
  }
  const [share]=await preview.listScopes(checkOwner);
  const scope=share && await preview.lookupScope(checkOwner,share.id);
  if (!scope) return stopped('the sample folder is no longer available.');
  try {
    const sample=await lstat(join(scope.root,'sample.txt'));
    if (!sample.isFile() || sample.size<1 || sample.size>65536 || sample.nlink!==1) throw new Error('Invalid sample.');
  } catch { return stopped('put a small ordinary disposable file named sample.txt in the sample share.'); }
  console.log('Desktop trial preflight passed (local checks only).');
  console.log('Direct HTTPS address: '+preview.approvalOrigin);
  console.log('Share ID: '+share.identity);
  console.log('Public certificate SHA-256: '+cert.fingerprint256);
  console.log('No service, files or settings changed. Verify the running HTTPS endpoint and actual Windows transfer separately.');
}
await main().catch(()=>stopped('could not complete local checks.'));
