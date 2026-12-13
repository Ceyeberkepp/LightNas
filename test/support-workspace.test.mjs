import test from 'node:test';
import assert from 'node:assert/strict';
import {createSupportQueue,filterSupportTickets,supportQueueMarkup,supportTicketDetails} from '../public/support-workspace.js';

const fixture=[
 {id:'A-123',subject:'Disk read alerts',status:'pending_review',severity:7,createdAt:'2026-12-12T15:30:00Z'},
 {id:'B-321',subject:'Backup issue',status:'resolved',severity:3,createdAt:null}
];
function queueFixture() {
 const node=()=>({value:'',textContent:'',innerHTML:'',handlers:{},addEventListener(type,fn){this.handlers[type]=fn;},
  contains(){return true;},querySelector(){return null;}});
 const children=Object.fromEntries(['search','status','summary','rows','detail'].map(key=>[key,node()]));
 const root={isConnected:true,querySelector(selector){return children[selector.slice('[data-ticket-'.length,-1)];}};
 return {root,...children,queue:createSupportQueue(root)};
}
test('queue combines exact status filter with case-insensitive subject and ticket ID',()=>{
 assert.deepEqual(filterSupportTickets(fixture,' DISK ','pending_review'),[fixture[0]]);
 assert.deepEqual(filterSupportTickets(fixture,'B-321'),[fixture[1]]);
 assert.deepEqual(filterSupportTickets(fixture,'disk','resolved'),[]);
});
test('workspace separates the queue and details and escapes all untrusted ticket fields',()=>{
 assert.match(supportQueueMarkup(),/<table>/);
 assert.match(supportQueueMarkup(),/<aside[^>]+data-ticket-detail/);
 const output=supportTicketDetails({id:'<foo>',subject:'<script>bad</script>',status:'"><img>',severity:'<b>'});
 assert.doesNotMatch(output,/<script|<img|<foo|<b>/);
 assert.match(output,/&lt;script&gt;/);
 assert.match(output,/Not provided/);
});
test('ticket queue search, details selection and new-ticket selection stay in sync',async()=>{
 const {queue,search,status,summary,rows,detail}=queueFixture();
 await queue.refresh(async()=>({tickets:fixture}));
 assert.match(detail.innerHTML,/Disk read alerts/);
 rows.handlers.click({target:{closest:()=>({dataset:{ticketId:'B-321'}})}});
 assert.match(detail.innerHTML,/Backup issue/);
 search.value='disk';search.handlers.input();
 assert.match(summary.textContent,/1 of 2/);assert.doesNotMatch(rows.innerHTML,/Backup issue/);
 status.value='resolved';status.handlers.change();
 assert.match(summary.textContent,/0 of 2/);
 await queue.refresh(async()=>({tickets:fixture}),'B-321');
 assert.match(detail.innerHTML,/Backup issue/);assert.equal(search.value,'');assert.equal(status.value,'');
});
test('a stale or detached queue response cannot replace the latest rendered tickets',async()=>{
 const {queue,root,detail}=queueFixture();
 let settle;
 const old=queue.refresh(()=>new Promise(resolve=>{settle=resolve;}));
 await queue.refresh(async()=>({tickets:[fixture[1]]}));
 settle({tickets:[fixture[0]]});await old;
 assert.match(detail.innerHTML,/Backup issue/);
 root.isConnected=false;
 await queue.refresh(async()=>({tickets:[fixture[0]]}));
 assert.match(detail.innerHTML,/Backup issue/);
});
