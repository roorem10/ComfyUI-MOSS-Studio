import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SOURCE_MAX, validateSource, portableProject, readProject, batchZip} from '../web/files.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const graph = json('../workflow.json');
const starter = json('../examples/phoenix-starter.json');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const fixture = () => new Blob([png], {type:'image/png'});
const sample = () => ({
  ...starter, randomize:true, settings:{
    ...starter.settings, mode:'img2img', source_image:'moss-studio-example.png',
    source_width:1, source_height:1
  }
});

test('v1 starter projects still load and omitted legacy controls use defaults', () => {
  const loaded = readProject(starter, graph);
  assert.deepEqual(loaded, {settings:starter.settings, randomize:false, source:null});
  const legacy = structuredClone(starter);
  delete legacy.settings.mode;
  delete legacy.randomize;
  legacy.settings.unknown_field = 'ignore';
  assert.deepEqual(readProject(legacy, graph), loaded);
  assert.equal(readProject(sample(), graph).settings.source_image, 'moss-studio-example.png');
});

test('portable projects round trip exact source bytes, settings and random seed preference', async () => {
  const input = sample();
  const saved = await portableProject(input, fixture());
  assert.equal(saved.version, 2);
  assert.equal(input.version, 1);
  assert.equal(input.source, undefined);
  assert.equal(saved.source.base64, png.toString('base64'));
  const restored = readProject(JSON.parse(JSON.stringify(saved)), graph);
  assert.deepEqual(restored.settings, input.settings);
  assert.equal(restored.randomize, true);
  assert.equal(restored.source.type, 'image/png');
  assert.deepEqual(Buffer.from(await restored.source.arrayBuffer()), png);
});

test('MIME type, source size and binary signatures are checked before embedding', async () => {
  for (const type of ['image/png','image/jpeg','image/webp'])
    assert.doesNotThrow(() => validateSource({size:SOURCE_MAX, type}));
  for (const size of [0, NaN, -1, SOURCE_MAX+1])
    assert.throws(() => validateSource({type:'image/png', size}));
  assert.throws(() => validateSource({type:'image/svg+xml',size:64}));
  await assert.rejects(portableProject(starter, fixture()));
  await assert.rejects(portableProject(sample(), new Blob([png],{type:'image/jpeg'})));
  await assert.rejects(portableProject(sample(), new Blob(['not png'],{type:'image/png'})));
});

test('portable source corruption, foreign workflows and unexpected setting types fail locally', async () => {
  const saved = await portableProject(sample(), fixture());
  for (const change of [
    {source:null}, {source:{type:'image/png',base64:'?='}},
    {source:{type:'image/png',base64:btoa('<html>')}},
    {source:{...saved.source, type:'image/webp'}}, {workflow_id:'other'},
    {settings:[]}, {randomize:'yes'}, {format:'unknown'}, {version:3}
  ]) assert.throws(() => readProject({...saved, ...change}, graph));
  for (const change of [
    {width:777}, {seed:Number.MAX_SAFE_INTEGER+1}, {prompt:['text']}, {steps:NaN},
    {source_image:'../../outside.png'}, {prefix:'/absolute/path'}, {mode:'txt2img'}
  ]) assert.throws(() => readProject({...saved, settings:{...saved.settings, ...change}}, graph));
});

test('batch ZIP uses safe unique filenames, intact payloads and matching central records', async () => {
  const images = [{filename:'../../NUL.png'}, {filename:'C:\\dir\\NUL.png'}, {filename:'大.png'}];
  const progress = [];
  const payloads = [png, png, Buffer.concat([png, Buffer.alloc(1024*1024, 91)])];
  // Precomputed independently with Python's zlib.crc32, including a chunk boundary.
  const checksums = [0x8856610d, 0x8856610d, 0x71cd38ab];
  const zip = await batchZip(images, async image => new Blob([payloads[images.indexOf(image)]]),
    (done,total) => progress.push([done,total]));
  assert.deepEqual(progress, [[1,3],[2,3],[3,3]]);
  assert.equal(zip.type, 'application/zip');
  const b = Buffer.from(await zip.arrayBuffer());
  const end = b.length - 22;
  assert.equal(b.readUInt32LE(end), 0x06054b50);
  assert.equal(b.readUInt16LE(end+10), images.length);
  let directory = b.readUInt32LE(end+16);
  assert.equal(directory + b.readUInt32LE(end+12), end);
  const names = new Set();
  for (let i=0; i<images.length; i++) {
    assert.equal(b.readUInt32LE(directory), 0x02014b50);
    const local = b.readUInt32LE(directory+42);
    assert.equal(b.readUInt32LE(local), 0x04034b50);
    assert.equal(b.readUInt16LE(local+8), 0);
    assert.equal(b.readUInt32LE(local+14), checksums[i]);
    assert.equal(b.readUInt32LE(directory+16), checksums[i]);
    const length = b.readUInt16LE(directory+28);
    const name = b.toString('utf8',directory+46,directory+46+length);
    assert.equal(name, b.toString('utf8',local+30,local+30+length));
    assert.doesNotMatch(name, /[\\/:]|\.\./);
    names.add(name);
    const start = local+30+length;
    assert.deepEqual(b.subarray(start,start+b.readUInt32LE(local+18)), payloads[i]);
    directory += 46+length;
  }
  assert.equal(directory, end);
  assert.equal(names.size, images.length);
});

test('batch download never emits a partial ZIP on a missing, oversized or invalid output', async () => {
  const image = {filename:'result.png'};
  await assert.rejects(batchZip([], fixture));
  await assert.rejects(batchZip(Array(257).fill(image), fixture));
  await assert.rejects(batchZip([image], () => ({size:512*1024*1024+1})));
  await assert.rejects(batchZip([image], () => new Blob(['<html>'])));
  await assert.rejects(batchZip([image,{filename:'missing.png'}], async item => {
    if (item !== image) throw new Error('File missing');
    return fixture();
  }), /File missing/);
});
