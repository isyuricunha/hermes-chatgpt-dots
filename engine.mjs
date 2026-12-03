import {chromium} from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {fileLock} from './file_lock.mjs';
import {atomicJson} from './atomic_json.mjs';

const origin='https://chatgpt.com';
const fail=message=>{throw new Error(message)};
const now=()=>new Date().toISOString();
export const digest=text=>crypto.createHash('sha256').update(text,'utf8').digest('hex');
export const canonicalText=text=>String(text).replace(/\r\n?/g,'\n');
export function validateTarget(url){
 try{
  const u=new URL(url);
  return u.origin===origin&&!u.username&&!u.password&&!u.search&&!u.hash&&/^\/dots\/[A-Za-z0-9_~-]{8,256}$/.test(u.pathname)?u.href:null;
 }catch{return null}
}
export const validId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(x);
export const validText=x=>typeof x==='string'&&x.trim().length>0&&x.length<=10000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(x);
async function readJson(file){
 try{return JSON.parse(await fs.readFile(file,'utf8'))}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
const receiptPath=(dir,id)=>path.join(dir,'receipts',digest(id)+'.json');
function summary(record,duplicate=false){
 return {success:record.status==='sent',status:record.status,request_id:record.request_id,
  sent_at:record.sent_at||null,duplicate,
  ...(record.status==='uncertain'?{error:'Delivery is unconfirmed; reconcile the original request, never blindly resend'}:{})};
}
export function findSubmission(rows,record){
 const prior=new Set(record.baseline_ids);
 const earliest=Date.parse(record.dispatch_at)-5000,latest=Date.parse(record.dispatch_at)+120000;
 const matches=rows.filter(r=>r.id&&!prior.has(r.id)&&r.self===true&&r.dot===false&&r.surface_count===1&&
  digest(canonicalText(r.text))===record.text_digest&&Date.parse(r.timestamp)>=earliest&&Date.parse(r.timestamp)<=latest);
 return matches.length===1?matches[0]:null;
}
async function snapshot(page){
 return page.locator('main article.message-row[data-message-id]').evaluateAll(rows=>rows.map(row=>{
  const bubbles=row.querySelectorAll('.message-body[data-message-id] .message-surface .message-bubble');
  return {id:row.getAttribute('data-message-id'),self:row.classList.contains('self'),dot:row.hasAttribute('data-dot-message'),
    surface_count:bubbles.length,text:bubbles.length===1?(()=>{
     const plain=bubbles[0].querySelectorAll(':scope > .message-text');
     if(plain.length===1&&plain[0].childElementCount===0)return plain[0].textContent;
     return bubbles[0].innerText||'';
    })():'',timestamp:row.querySelector('time[datetime]')?.getAttribute('datetime')||null};
 }));
}
async function verifiedPage(page,target,name){
 if(validateTarget(page.url())!==target)fail('Dot URL changed or is not configured destination');
 const heading=page.getByRole('heading',{name,exact:true,level:2});
 const profile=page.getByRole('button',{name,exact:true});
 const title=heading.or(profile).filter({visible:true});
 await title.first().waitFor({state:'visible',timeout:25000});
 if(await heading.count()>1||await profile.count()>1||!await title.count())fail('Dot identity ambiguous');
 const box=page.getByRole('textbox',{name:'Message',exact:true}),send=page.getByRole('button',{name:'Send',exact:true});
 await box.waitFor({state:'visible',timeout:25000});
 await send.waitFor({state:'visible',timeout:10000});
 if(await box.count()!==1||await send.count()!==1||!await box.isEditable()||validateTarget(page.url())!==target)fail('Dot composer ambiguous or unavailable');
 return {box,send};
}
async function openDot(browser,config){
 const ctx=browser.contexts()[0];if(!ctx)fail('No authenticated browser context');
 const page=await ctx.newPage();
 try{
  await page.goto(config.url,{waitUntil:'domcontentloaded',timeout:25000});
  await verifiedPage(page,config.url,config.name);
  return page;
 }catch(e){await page.close().catch(()=>{});throw e;}
}
async function checkComposer(box,send,expected){
 if(await box.count()!==1||await send.count()!==1||!await box.isEditable())fail('Dot composer changed');
 const text=await box.evaluate(el=>{
  // ProseMirror represents pasted newlines as individual paragraphs.
  // innerText adds visual blank lines between block elements; reconstruct
  // the authored line structure rather than comparing those visual gaps.
  if(!el.classList.contains('ProseMirror'))return el.innerText;
  const paragraphs=[...el.children];
  if(!paragraphs.length||paragraphs.some(p=>p.tagName!=='P')||
     [...el.childNodes].some(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim()))
    return null;
  const lines=[];
  for(const p of paragraphs){
   let line='';
   for(const n of p.childNodes){
    if(n.nodeType===Node.TEXT_NODE)line+=n.textContent;
    else if(n.nodeType===Node.ELEMENT_NODE&&n.tagName==='BR'){
     if(!n.classList.contains('ProseMirror-trailingBreak'))line+='\n';
    }else return null;
   }
   lines.push(line);
  }
  return lines.join('\n');
 });
 if(text===null)fail('Dot composer contains unsupported rich text; preserved');
 if(expected===null?text.trim()!=='':canonicalText(text)!==canonicalText(expected))
  fail(expected===null?'Dot composer contains an existing draft; preserved':'Composer changed; no message sent');
 const clean=await box.evaluate(el=>{
  const buttons=[...document.querySelectorAll('button[aria-label="Send"]')].filter(b=>b.getClientRects().length);
  if(buttons.length!==1)return false;
  let root=el;while(root&&!root.contains(buttons[0]))root=root.parentElement;
  if(!root||root===document.body||root.tagName==='MAIN')return false;
  root=root.parentElement||root;
  const known=new Set(['Add files and more','Dictate','Send']);
  const controls=[...root.querySelectorAll('button,[role="button"]')].filter(b=>b.getClientRects().length);
  if(controls.some(b=>!known.has(b.getAttribute('aria-label'))))return false;
  if([...root.querySelectorAll('input[type=file]')].some(i=>i.files?.length))return false;
  return !root.querySelector('img,video,audio,[data-testid*="attachment"],[data-testid*="reply-preview"]');
 });
 if(!clean)fail('Dot composer has attachment, reply context, or unfamiliar controls; preserved');
}
async function waitForSubmission(page,record,timeout=10000){
 const end=Date.now()+timeout;
 do{
  if(validateTarget(page.url())===record.target_url){
   const row=findSubmission(await snapshot(page),record);
   if(row)return row;
  }
  await page.waitForTimeout(350);
 }while(Date.now()<end);
 return null;
}
async function verifyPersisted(browser,config,record){
 let page;
 try{page=await openDot(browser,config);return await waitForSubmission(page,record,7000);}
 finally{await page?.close().catch(()=>{})}
}
export async function runOperation({action,args,dir,cdp,connect=chromium.connectOverCDP.bind(chromium)}){
 if(!['configure','check','send','status','reconcile'].includes(action))fail('Unsupported action');
 if(['send','status','reconcile'].includes(action)&&!validId(args.request_id))fail('Invalid request_id');
 if(action==='send'&&!validText(args.text))fail('Message must contain 1 to 10000 characters of text');
 if(action==='configure'&&(typeof args.name!=='string'||!args.name.trim()||args.name.length>100))fail('Expected exact Dot name');
 const release=await fileLock(path.join(dir,'dispatch'),'Another Dot operation is in progress');
 let browser,page,record;
 try{
  const config=await readJson(path.join(dir,'settings.json'));
  if(action==='status'){
   record=await readJson(receiptPath(dir,args.request_id));
   if(!record||record.request_id!==args.request_id)fail('Unknown request_id');
   return summary(record);
  }
  if(action!=='configure'&&(!config||validateTarget(config.url)!==config.url||typeof config.name!=='string'))fail('Configure the authorized Dot with hermes chatgpt-dots configure --name NAME');
  if(action==='send'||action==='reconcile'){
   record=await readJson(receiptPath(dir,args.request_id));
   if(record){
    if(record.request_id!==args.request_id||record.target_url!==config.url)fail('Receipt target mismatch');
    if(action==='send'){
     if(record.text_digest!==digest(canonicalText(args.text)))fail('request_id already belongs to a different message');
     return summary(record,true);
    }
    if(record.status==='sent')return summary(record,true);
   }else if(action==='reconcile')fail('Unknown request_id');
  }
  if(!cdp)fail('Hermes browser.cdp_url is not configured');
  browser=await connect(cdp,{timeout:12000});
  if(action==='configure'){
   const ctx=browser.contexts()[0];if(!ctx)fail('No authenticated browser context');
   page=await ctx.newPage();
   await page.goto(origin+'/dots',{waitUntil:'domcontentloaded',timeout:25000});
   await page.waitForURL(u=>!!validateTarget(u.href),{timeout:20000});
   const url=validateTarget(page.url());
   await verifiedPage(page,url,args.name);
   if(config&&(config.url!==url||config.name!==args.name))fail('A different Dot is already configured; review local settings');
   await atomicJson(path.join(dir,'settings.json'),{name:args.name,url});
   return {success:true,status:'configured',name:args.name};
  }
  if(action==='check'){page=await openDot(browser,config);return {success:true,status:'ready',name:config.name};}
  if(action==='reconcile'){
   const row=await verifyPersisted(browser,config,record);
   if(row){record={...record,status:'sent',sent_at:now(),message_id:row.id};await atomicJson(receiptPath(dir,args.request_id),record);}
   return summary(record);
  }
  page=await openDot(browser,config);
  const {box,send}=await verifiedPage(page,config.url,config.name);
  await checkComposer(box,send,null);
  const baseline=await snapshot(page),text=canonicalText(args.text);
  await box.focus();await page.keyboard.insertText(text);await page.waitForTimeout(150);
  await checkComposer(box,send,text);
  if(validateTarget(page.url())!==config.url||!await send.isEnabled())fail('Dot Send unavailable or target changed; no message sent');
  // Durable intent precedes the only UI click. A crash must never cause an automatic resend.
  record={request_id:args.request_id,target_url:config.url,text_digest:digest(text),
    baseline_ids:baseline.map(r=>r.id).filter(Boolean),created_at:now(),dispatch_at:now(),status:'uncertain'};
  await atomicJson(receiptPath(dir,args.request_id),record);
  try{
   await checkComposer(box,send,text);
   if(validateTarget(page.url())!==config.url||!await send.isEnabled())return summary(record);
   await send.click({timeout:8000});
   await waitForSubmission(page,record);
   await page.close().catch(()=>{});page=null;
   const row=await verifyPersisted(browser,config,record);
   if(row){record={...record,status:'sent',sent_at:now(),message_id:row.id};await atomicJson(receiptPath(dir,args.request_id),record);}
  }catch{return summary(record);}
  return summary(record);
 }finally{await page?.close().catch(()=>{});await browser?.close().catch(()=>{});await release();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const emit=value=>process.stdout.write(JSON.stringify(value)+'\n');
 let payload;
 try{
  payload=JSON.parse(readFileSync(0,'utf8'));
  if(!payload||typeof payload!=='object'||!path.isAbsolute(payload.dir))fail('Invalid engine input');
 }catch{emit({success:false,status:'error',error:'Invalid engine input'});process.exit(1);}
 const watchdog=setTimeout(()=>{emit({success:false,status:'unknown',request_id:payload.args?.request_id,error:'Operation timed out; check original receipt before retrying'});process.exit(124)},105000);
 runOperation(payload).then(result=>{clearTimeout(watchdog);emit(result);if(!result.success)process.exitCode=1;})
 .catch(e=>{clearTimeout(watchdog);
  const safe=/^(Unsupported action|Invalid request_id|Message must|Expected exact|Another Dot|Dot |No authenticated|Configure the authorized|Receipt target mismatch|request_id already|Unknown request_id|Hermes browser|A different Dot|Composer changed)/.test(e.message||'');
  emit({success:false,status:'error',request_id:payload.args?.request_id,error:safe?String(e.message).slice(0,300):'Dot browser operation failed; inspect the receipt before retrying'});process.exitCode=1;
 });
}
