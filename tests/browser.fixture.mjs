import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {runOperation,digest} from '../engine.mjs';
import {atomicJson} from '../atomic_json.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const url='https://chatgpt.com/dots/1234567890abcdef';
let browser,ctx,dir,rows,clicks,draft,extra,rich=false,hidePersisted=false;
before(async()=>{browser=await chromium.launch({headless:true});ctx=await browser.newContext({serviceWorkers:'block'});
 dir=await fs.mkdtemp(path.join(os.tmpdir(),'dots-fixture-'));
 await ctx.route('**/*',async route=>{
  if(route.request().url()!==url)return route.abort();
  const html='<!doctype html><h2 style="display:none">Test Dot</h2><button>Test Dot</button><main><div id="history"></div><section><div><div><div role="textbox" aria-label="Message" contenteditable="true" style="white-space:pre-wrap;min-height:24px" class="'+(rich?'ProseMirror':'')+'"></div><button aria-label="Send" disabled>Send</button>'+(extra?'<button aria-label="Remove attachment">x</button>':'')+'</div></div></section></main>';
  await route.fulfill({status:200,contentType:'text/html',body:html});
 });
});
after(async()=>{await browser?.close();await fs.rm(dir,{recursive:true,force:true})});
const connect=async()=>({contexts:()=>[{newPage:async()=>{
 const p=await ctx.newPage(),goto=p.goto.bind(p);
 p.goto=async(...args)=>{
  const result=await goto(...args);
  await p.exposeFunction('persistMessage',async text=>{
   clicks++;rows.push({id:'new-'+clicks,text,timestamp:new Date().toISOString()});return rows.at(-1);
  });
  await p.evaluate(({rows,draft,rich})=>{
   const history=document.getElementById('history');
   const add=r=>{
    const a=document.createElement('article');a.className='message-row self';a.dataset.messageId=r.id;
    const body=document.createElement('div');body.className='message-body';body.dataset.messageId=r.id;
    const surface=document.createElement('div');surface.className='message-surface';
    const bubble=document.createElement('div');bubble.className='message-bubble';bubble.style.whiteSpace='pre-wrap';bubble.textContent=r.text;
    surface.append(bubble);body.append(surface);a.append(body);
    const time=document.createElement('time');time.dateTime=r.timestamp;a.append(time);history.append(a);
   };
   rows.forEach(add);
   const box=document.querySelector('[role=textbox]'),send=document.querySelector('button[aria-label=Send]');
   const getText=()=>rich?[...box.children].map(p=>p.textContent).join('\n'):box.innerText;
   const putText=text=>{
    if(!rich){box.textContent=text;return;}
    box.replaceChildren(...text.split('\n').map(line=>{const p=document.createElement('p');p.textContent=line;return p;}));
   };
   putText(draft||'');send.disabled=!getText();
   if(rich)box.addEventListener('beforeinput',e=>{
    if(e.inputType==='insertText'&&typeof e.data==='string'){e.preventDefault();putText(e.data);send.disabled=!getText();}
   });
   box.addEventListener('input',()=>send.disabled=!box.innerText.trim());
   send.addEventListener('click',async()=>{const r=await window.persistMessage(getText());add(r);putText('');send.disabled=true;});
  },{rows:hidePersisted?[]:rows,draft,rich});
  return result;
 };
 return p;
}}],close:async()=>{}});
test('Chromium verifies persisted message and suppresses duplicate key',async()=>{
 rows=[{id:'old',text:'already there',timestamp:new Date().toISOString()}];clicks=0;draft='';extra=false;
 await atomicJson(path.join(dir,'settings.json'),{name:'Test Dot',url});
 const args={request_id:'run-one',text:'Olá, test Dot'};
 const out=await runOperation({action:'send',args,dir,cdp:'fixture',connect});
 assert.equal(out.status,'sent');assert.equal(clicks,1);
 assert.equal((await runOperation({action:'send',args,dir,cdp:'fixture',connect})).duplicate,true);
 assert.equal(clicks,1);
 const saved=JSON.parse(await fs.readFile(path.join(dir,'receipts',digest(args.request_id)+'.json'),'utf8'));
 assert.equal(saved.text_digest,digest(args.text));assert.ok(!JSON.stringify(saved).includes(args.text));
});
test('Chromium preserves foreign draft and blocks attachments',async()=>{
 clicks=0;draft='human draft';extra=false;
 const args={request_id:'run-two',text:'authorized'};
 await assert.rejects(runOperation({action:'send',args,dir,cdp:'fixture',connect}),/existing draft/);
 draft='';extra=true;
 await assert.rejects(runOperation({action:'send',args,dir,cdp:'fixture',connect}),/attachment/);
 assert.equal(clicks,0);extra=false;
});

test('ProseMirror paragraph serialization preserves multiline authored text',async()=>{
 rows=[];clicks=0;draft='';extra=false;rich=true;
 try{
  const args={request_id:'run-multiline',text:'Olá, Dot!\nLinha dois\n\nLinha quatro'};
  const result=await runOperation({action:'send',args,dir,cdp:'fixture',connect});
  assert.equal(result.status,'sent');assert.equal(rows[0].text,args.text);
  assert.equal(clicks,1);
 }finally{rich=false;}
});

test('Delayed persisted transcript is recovered by original receipt without another click',async()=>{
 rows=[];clicks=0;draft='';extra=false;hidePersisted=true;
 const args={request_id:'delayed-receipt',text:'synthetic delayed confirmation'};
 try{
  const first=await runOperation({action:'send',args,dir,cdp:'fixture',connect});
  assert.equal(first.status,'uncertain');
  assert.equal(clicks,1);
  const duplicate=await runOperation({action:'send',args,dir,cdp:'fixture',connect});
  assert.equal(duplicate.status,'uncertain');assert.equal(duplicate.duplicate,true);
  hidePersisted=false;
  const recovered=await runOperation({action:'reconcile',args:{request_id:args.request_id},dir,cdp:'fixture',connect});
  assert.equal(recovered.status,'sent');assert.equal(clicks,1);
 }finally{hidePersisted=false;}
});
