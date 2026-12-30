import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  presets, applyPreset, defaults, imageToImageGraph, importWorkflow, patchGraph,
  memoryWarning, modelDownload, validateSettings, validateValue
} from '../web/workflow.mjs';

const graph = JSON.parse(readFileSync(new URL('../workflow.json', import.meta.url)));
const settings = defaults(graph);
const imageSettings = {
  ...settings, mode:'img2img', source_image:'studio/source.jpg', source_width:2048, source_height:1152,
  prompt:'A phoenix', negative:'Noise', seed:107, prefix:'studio/phoenix', img2img_denoise:0.35,
  batch:3, denoise:0.9, crop:'disabled', resize_method:'bilinear'
};
const node = (graph, id) => graph.nodes.find(n => n.id === id);

// Companion release v1.1. Use its independent expectations, including the
// smaller VAE and half-length guidance on the Quick Preview preset.
const expected = {
  quick:['Quick Preview','sft_int8_convrot','flux2-vae_small',1024,1024,25,2.5,'er_sde','simple',0.5],
  balanced:['Balanced','sft_int8_convrot','flux2-vae',1920,1088,50,3,'euler','sgm_uniform',1],
  cinematic:['Cinematic','sft_bf16','flux2-vae',2560,1088,50,3,'euler','sgm_uniform',1]
};
test('the three presets match the companion workflows and preserve project-specific controls',()=>{
  const input = Object.freeze({...imageSettings, shift:3, single_layers:'', double_layers:'5', weight_dtype:'other'});
  for (const [key,[label,model,vae,width,height,steps,cfg,sampler,scheduler,end_percent]] of Object.entries(expected)) {
    assert.equal(presets[key].label,label);
    const applied = applyPreset(input,key);
    assert.deepEqual(applied,{
      ...imageSettings, model:'moss_image_' + model + '.safetensors', vae:vae + '.safetensors',
      encoder:'qwen3.5_9b_w4a8_gptq.safetensors', encoder_type:'moss_image', encoder_device:'default',
      weight_dtype:'default', width,height,batch:1,steps,cfg,sampler,scheduler,denoise:1,
      shift:5,sampling:'flow',single_layers:'22',double_layers:'',start_percent:0,end_percent
    });
    assert.deepEqual(validateSettings(applied),applied);
  }
  assert.throws(()=>applyPreset(input,'__proto__'));
});

test('preset and custom workflow exports update node labels and download metadata',()=>{
  const quick = patchGraph(graph,applyPreset(settings,'quick'));
  assert.match(node(quick,6).title,/1024 × 1024/);
  assert.match(node(quick,16).title,/25 steps.*2\.5.*er_sde.*simple/);
  assert.match(node(quick,1).properties.models[0].url,/moss_image_sft_int8_convrot\.safetensors$/);
  assert.equal(node(quick,3).properties.models[0].name,'flux2-vae_small.safetensors');
  const custom = patchGraph(graph,{...settings,model:'moss_image_custom.safetensors',shift:4});
  assert.equal(node(custom,1).properties.models,undefined);
  assert.match(node(custom,15).title,/Shift 4/);
  assert.equal(modelDownload('unknown/model.safetensors'),null);
  assert.equal(modelDownload('nested\\moss_image_base_bf16.safetensors').directory,'diffusion_models');
  assert.equal(modelDownload(settings.encoder).directory,'text_encoders');
  const options = ['COMBO',{options:[settings.model]}];
  assert.doesNotThrow(()=>validateValue(settings.model,options,'model'));
  assert.throws(()=>validateValue(presets.quick.settings.model,options,'model'),/unavailable/);
});

test('workflow import maps settings only, ignoring titles, notes, URLs and untrusted metadata',()=>{
  const wanted = {...applyPreset(settings,'balanced'),prompt:'River by moonlight'};
  const incoming = patchGraph(graph,wanted);
  incoming.id = 'a-different-workflow-id';
  incoming.extra = {unrelated:'ignore'};
  node(incoming,1).properties.models = [{name:'other',url:'https://invalid.example/'}];
  node(incoming,5).title = 'Positive prompt';
  incoming.nodes.reverse();
  const imported = importWorkflow(incoming,graph);
  assert.deepEqual(imported,wanted);
  const output = patchGraph(graph,imported);
  assert.equal(output.id,graph.id);
  assert.match(node(output,1).properties.models[0].url,/^https:\/\/huggingface\.co\/Comfy-Org\/MOSS-Image\//);
});

test('plain positional ComfyUI widgets and renumbered nodes import without changing prompt polarity',()=>{
  const data = structuredClone(graph);
  data.nodes = data.nodes.filter(n => n.type !== 'Note');
  for (const n of data.nodes) {
    delete n.widgets_values_named;
    n.id += 100;
  }
  node(data,116).widgets_values.splice(1,1); // No control_after_generate.
  node(data,115).widgets_values.pop();      // Optional sampling.
  data.links = data.links.map(([id,from,out,to,slot,type])=>({
    id,origin_id:from+100,origin_slot:out,target_id:to+100,target_slot:slot,type
  }));
  assert.deepEqual(importWorkflow(data,graph),settings);
});

test('image-to-image workflow import round-trips source, crop, strength, dimensions and both denoise controls',()=>{
  const data = imageToImageGraph(patchGraph(graph,imageSettings),imageSettings);
  assert.deepEqual(importWorkflow(data,graph),imageSettings);
  for (const n of data.nodes) delete n.widgets_values_named;
  assert.deepEqual(importWorkflow(data,graph),imageSettings);
  delete data.extra.moss_studio;
  assert.deepEqual(importWorkflow(data,graph),{...imageSettings,source_width:0,source_height:0,denoise:1});
});

test('API prompts, missing links, unexpected nodes, bypassed inputs and inconsistent values are rejected',()=>{
  for (const edit of [
    d=>d.links.pop(),
    d=>d.links[0][1]=3,
    d=>node(d,15).inputs[0].link=99,
    d=>node(d,1).type='Unknown',
    d=>node(d,1).mode=4,
    d=>d.nodes.push({id:99,type:'OtherNode'}),
    d=>node(d,16).widgets_values[2]=12,
    d=>node(d,16).widgets_values_named.steps=0
  ]) {
    const incoming = structuredClone(graph);
    edit(incoming);
    assert.throws(()=>importWorkflow(incoming,graph));
  }
  assert.throws(()=>importWorkflow({1:{class_type:'UNETLoader'}},graph));
});

test('settings validation retains only supported fields and rejects unsafe paths and invalid values',()=>{
  assert.deepEqual(validateSettings({...settings,extraField:true}),settings);
  assert.equal(validateSettings({...settings,model:'nested\\'+settings.model}).model,'nested\\'+settings.model);
  for (const values of [
    {model:'../'+settings.model}, {encoder:'C:\\Users\\example\\'+settings.encoder},
    {vae:'https://example.org/flux2-vae.safetensors'}, {prefix:'../outside'},
    {source_image:'nested/../../escape.png'}, {mode:'img2img'}, {mode:'unsupported'},
    {encoder_type:'unrelated'}, {steps:1.5}, {cfg:Infinity}, {seed:2**53},
    {seed:0.0000000001},{width:769},{height:0},{batch:0},{img2img_denoise:1},
    {single_layers:'1,bad'}, {start_percent:0.8,end_percent:0.2}, {prompt:' '}, {negative:null},
    {cfg:'5'}, {denoise:-1}, {source_width:-5}, {sampler:[]}
  ]) assert.throws(()=>validateSettings({...settings,...values}),JSON.stringify(values));
});

test('memory guidance is advisory and recognizes independent workload factors',()=>{
  const quick = applyPreset(settings,'quick');
  assert.equal(memoryWarning(quick),'');
  assert.match(memoryWarning({...quick,batch:2}),/batch/);
  assert.match(memoryWarning({...quick,model:settings.model}),/BF16/);
  assert.match(memoryWarning(applyPreset(settings,'balanced')),/canvas/);
});
