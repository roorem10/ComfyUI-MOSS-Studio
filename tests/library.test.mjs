import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {defaults} from '../web/workflow.mjs';
import {historyRecord, historyLimit, addRun, savePair, readLibrary} from '../web/library.mjs';

const settings = defaults(JSON.parse(readFileSync(new URL('../workflow.json', import.meta.url))));
const run = {prompt_id:'r01', startedAt:1750000000000, settings, workflow:{}, prompt:{}, privateData:'SECRET'};
const files = ['a.png','b.png'].map(filename => ({filename, subfolder:'moss-studio/out', type:'output'}));
const entry = historyRecord(run,files);

test('history saves exact values, including the seed and all filenames, without copying server data', () => {
  const a = historyRecord({...run, settings:{...settings,unknown:'SECRET'}},
    files.map(image => ({...image, data:'SECRET'})));
  assert.deepEqual(a,{run:{prompt_id:run.prompt_id, startedAt:run.startedAt, settings}, images:files});
  assert.notEqual(a.run.settings,settings);
  assert.notEqual(a.images[0],files[0]);
  assert.deepEqual(readLibrary({getItem:()=>JSON.stringify([null,{},a])},'moss-studio.history.v1'),[a]);
});

test('image-to-image history keeps source, resize and strength settings', () => {
  const img = {...settings, mode:'img2img',source_image:'moss-studio-0009.png',source_width:1800,
    source_height:840, img2img_denoise:0.6, crop:'disabled'};
  assert.deepEqual(historyRecord({...run, settings:img},files).run.settings,img);
});

test('history is bounded and keeps the newest result once per job', () => {
  let rows = [];
  for (let i=0; i<historyLimit+10; i++) rows=addRun(rows, historyRecord({...run, prompt_id:'job-'+i},files));
  assert.equal(rows.length,historyLimit);
  assert.equal(rows.at(-1).run.prompt_id,'job-10');
  rows=addRun(rows,rows.at(-1));
  assert.equal(rows.length,historyLimit);
  assert.equal(rows[0].run.prompt_id,'job-10');
  assert.equal(new Set(rows.map(r => r.run.prompt_id)).size,historyLimit);
});

test('discard malformed history, including unsafe paths, invalid seeds and non-output records', () => {
  for (const filename of ['../a.png','folder\\file','data:image/png','',null])
    assert.equal(historyRecord(run,[{filename}]),null);
  for (const subfolder of ['../','one/../two','a\\..\\b','C:\\source','/path'])
    assert.equal(historyRecord(run,[{filename:'a.png',subfolder}]),null);
  assert.equal(historyRecord(run,[{...files[0],type:'input'}]),null);
  assert.equal(historyRecord({...run, settings:{...settings,seed:2**53}},files),null);
  assert.equal(historyRecord({...run, settings:{...settings,source_image:'data:fake'}},files),null);
  assert.equal(historyRecord(run,[]),null);
  assert.equal(historyRecord(undefined,files),null);
});

test('save and rename prompt pairs without saving unrelated fields or silently overwriting', () => {
  const first = savePair([], '  Storm   ', {...settings, prompt:'Portrait\n雨', negative:'Letters'});
  assert.deepEqual(first,[{name:'Storm',prompt:'Portrait\n雨',negative:'Letters'}]);
  const two = savePair(first,'Evening',{prompt:'Sunset',negative:''});
  const renamed = savePair(two,'Rain',first[0],'Storm');
  assert.deepEqual(renamed,[{...first[0],name:'Rain'},two[0]]);
  assert.equal(first[0].name,'Storm');
  assert.throws(()=>savePair(two,' EVENING ',first[0],'Storm'),/already/);
  assert.throws(()=>savePair(two,'storm',settings),/already/);
  assert.throws(()=>savePair(two,'',settings));
  assert.throws(()=>savePair(two,'Test',{prompt:'',negative:'negative only'}));
});

test('prompt store drops malformed records and retains text literally', () => {
  const pair = {name:'<img>',prompt:'<script>alert(1)</script>',negative:'<style>'};
  const storage = {getItem:()=>JSON.stringify([{},null,false,pair,{...pair,negative:42}])};
  assert.deepEqual(readLibrary(storage,'moss-studio.prompts.v1'),[pair]);
  assert.throws(()=>readLibrary({getItem:()=>'{}'},'moss-studio.history.v1'));
});
