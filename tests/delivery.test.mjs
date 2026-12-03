import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateTarget,validId,validText,digest,findSubmission,runOperation} from '../engine.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {atomicJson} from '../atomic_json.mjs';
const url='https://chatgpt.com/dots/1234567890abcdef';
test('target, key, and bounded text validation',()=>{
 assert.equal(validateTarget(url),url);
 assert.equal(validateTarget(url+"~another_segment"),url+"~another_segment");
 for(const value of [url+'?x=1',url+'/extra',url.replace('chatgpt.com','example.com'),'https://chatgpt.com/dots','http://chatgpt.com/dots/12345678','https://x@chatgpt.com/dots/12345678'])assert.equal(validateTarget(value),null);
 assert.ok(validId('daily:2026-12-03'));
 for(const id of ['../x','a/b','','a'.repeat(121)])assert.equal(validId(id),false);
 assert.ok(validText('Olá\nmundo'));assert.ok(!validText(' '));assert.ok(!validText('x'.repeat(10001)));assert.ok(!validText('x\0'));
});
test('receipt requires one new self-authored exact matching message',()=>{
 const time=new Date().toISOString();
 const record={baseline_ids:['old'],dispatch_at:time,text_digest:digest('hello')};
 const row={id:'new',self:true,dot:false,surface_count:1,text:'hello',timestamp:time};
 assert.equal(findSubmission([row],record),row);
 for(const r of [{...row,id:'old'},{...row,self:false},{...row,dot:true},{...row,text:'hello!'},{...row,surface_count:2},{...row,timestamp:'2020-01-01T00:00:00Z'}])assert.equal(findSubmission([r],record),null);
 assert.equal(findSubmission([row,{...row,id:'other'}],record),null);
});
test('duplicate keys never reconnect; changed content cannot reuse a key',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dots-unit-'));
 try{
  await atomicJson(path.join(dir,'settings.json'),{url,name:'Test'});
  const id='run-1';const file=path.join(dir,'receipts',digest(id)+'.json');
  const rec={request_id:id,target_url:url,text_digest:digest('hello'),status:'uncertain'};
  await atomicJson(file,rec);
  const opts={dir,cdp:'unused',connect:async()=>{throw Error('must not connect')},args:{request_id:id,text:'hello'}};
  const dup=await runOperation({...opts,action:'send'});assert.equal(dup.status,'uncertain');assert.equal(dup.duplicate,true);
  await assert.rejects(runOperation({...opts,action:'send',args:{...opts.args,text:'different'}}),/different message/);
  await atomicJson(file,{...rec,status:'sent'});
  const done=await runOperation({...opts,action:'send'});assert.equal(done.status,'sent');assert.equal(done.duplicate,true);
  assert.equal((await fs.stat(file)).mode&0o777,0o600);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
