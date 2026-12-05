// End-to-end benchmark includes process launch and protocol copying.
// Do not use results to infer disk/network performance.
import {randomBytes} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {LdsNativeParity} from '../src/lds-native-parity.mjs';

const binary=process.env.LDS_PARITY_BINARY;
if(!binary)throw Error('Set LDS_PARITY_BINARY to the compiled release binary');
const engine=new LdsNativeParity(binary);
const mul=(a,b)=>{
 let result=0;
 while(b){if(b&1)result^=a;a=(a<<1)^((a&128)?0x11d:0);b>>=1;}
 return result;
};
function reference(shards){
 const p=Buffer.alloc(shards[0].length),q=Buffer.alloc(p.length);
 let coefficient=1;
 for(const shard of shards){
  const table=Uint8Array.from({length:256},(_,i)=>mul(coefficient,i));
  for(let i=0;i<shard.length;i++){p[i]^=shard[i];q[i]^=table[shard[i]];}
  coefficient=mul(coefficient,2);
 }
 return [p,q];
}
for(const size of [65536,1048576]){
 const data=Array.from({length:8},()=>randomBytes(size));
 const expected=reference(data);
 assert.deepEqual(await engine.encode(data),expected);
 const measure=async fn=>{
   const times=[];
   for(let i=0;i<10;i++){const start=performance.now();const result=await fn();times.push(performance.now()-start);assert.deepEqual(result,expected);}
   times.sort((a,b)=>a-b);
   return (times[4]+times[5])/2;
 };
 const js=await measure(()=>reference(data));
 const rust=await measure(()=>engine.encode(data));
 console.log(JSON.stringify({shardBytes:size,dataShards:8,parityShards:2,jsMedianMs:js,rustMedianMs:rust,speedup:js/rust}));
}
