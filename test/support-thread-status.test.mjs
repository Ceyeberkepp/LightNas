import test from 'node:test';
import assert from 'node:assert/strict';
import {supportThreadDialog} from '../public/support-thread.js';

test('ticket actions follow current manager status and a conflict preserves unsent text', async () => {
  const elements=new Map();
  const element=(key)=> {
    if(!elements.has(key))elements.set(key,{
      textContent:'',children:[],hidden:false,disabled:false,
      querySelector:element,append(...children){this.children.push(...children);},
      replaceChildren(){this.children=[];this.textContent='';},
    });
    return elements.get(key);
  };
  const dialog=element('dialog');
  dialog.setAttribute=()=>{};
  dialog.showModal=()=>{dialog.open=true;};
  dialog.addEventListener=()=>{};
  const form=element('[data-thread-reply]');
  form.elements={body:{value:''}};
  form.reset=()=>{form.elements.body.value='';};
  const root={isConnected:true,append(){},ownerDocument:{createElement:tag=>tag==='dialog'?dialog:{
    textContent:'',append(){},
  }}};
  const cached={id:'1234',subject:'Stale queue ticket',description:'Fixture',status:'human_required'};
  let status='awaiting_customer', attempts=0, failList=false;
  const request=async (path)=>{
    if(path.endsWith('/messages'))return {messages:[{body:'Technician reply',author:'human'}]};
    if(path.endsWith('/resolve')){
      attempts++;
      throw Object.assign(new Error('The ticket status changed.'),{status:409});
    }
    assert.equal(path,'/api/support/tickets');
    if(failList)return {tickets:[]};
    return {tickets:[{...cached,status}]};
  };
  supportThreadDialog(root,request,()=>{})(cached);
  const settled=()=>new Promise(setImmediate);
  const resolve=element('[data-thread-resolve]');
  const refresh=element('[data-thread-refresh]');
  await settled();
  assert.equal(element('[data-thread-status]').textContent,'awaiting customer');
  assert.equal(resolve.hidden,false);
  assert.equal(element('[data-thread-messages]').children.length,1);
  form.elements.body.value='unsent draft';
  status='human_required';
  resolve.onclick();
  await settled();
  assert.equal(attempts,1);
  assert.equal(element('[data-thread-error]').textContent,'The ticket status changed.');
  assert.equal(element('[data-thread-status]').textContent,'human required');
  assert.equal(form.elements.body.value,'unsent draft');
  assert.equal(resolve.hidden,true);
  failList=true;
  refresh.onclick();
  await settled();
  assert.equal(resolve.hidden,true);
  assert.equal(form.hidden,true);
  assert.equal(form.elements.body.value,'unsent draft');
  assert.match(element('[data-thread-error]').textContent,/status is unavailable/);
});
