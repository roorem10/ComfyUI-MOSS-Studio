// This adapter retains the supplied graph's node IDs and every model connection.
export const fields = {
  model: [1, 'unet_name'], weight_dtype: [1, 'weight_dtype'],
  encoder: [2, 'clip_name'], encoder_type: [2, 'type'], encoder_device: [2, 'device'],
  vae: [3, 'vae_name'], prompt: [4, 'text'], negative: [5, 'text'],
  width: [6, 'width'], height: [6, 'height'], batch: [6, 'batch_size'],
  shift: [15, 'shift'], sampling: [15, 'sampling'],
  double_layers: [13, 'double_layers'], single_layers: [13, 'single_layers'],
  start_percent: [13, 'start_percent'], end_percent: [13, 'end_percent'],
  seed: [16, 'seed'], steps: [16, 'steps'], cfg: [16, 'cfg'],
  sampler: [16, 'sampler_name'], scheduler: [16, 'scheduler'],
  denoise: [16, 'denoise'], prefix: [18, 'filename_prefix']
};

export const experimentalDefaults = {mode:'txt2img', source_image:'', source_width:0,
  source_height:0, img2img_denoise:0.55, resize_method:'lanczos', crop:'center'};
export const projectKeys = [...Object.keys(fields), ...Object.keys(experimentalDefaults)];
export const img2imgNodeTypes = ['LoadImage','ImageScale','VAEEncode','RepeatLatentBatch'];

// Presets contain generation controls only. Prompts, seed, source and output naming
// are properties of the user's project and survive a change of preset.
const common = {
  encoder:'qwen3.5_9b_w4a8_gptq.safetensors', encoder_type:'moss_image',
  encoder_device:'default', weight_dtype:'default', batch:1, denoise:1,
  shift:5, sampling:'flow', double_layers:'', single_layers:'22', start_percent:0,
};
const quality = {
  ...common, vae:'flux2-vae.safetensors', steps:50, cfg:3, sampler:'euler',
  scheduler:'sgm_uniform', end_percent:1
};
const sftInt8 = 'moss_image_sft_int8_convrot.safetensors';
export const presets = {
  quick: {label:'Quick Preview', settings:{
    ...common, model:sftInt8, vae:'flux2-vae_small.safetensors', width:1024, height:1024,
    steps:25, cfg:2.5, sampler:'er_sde', scheduler:'simple', end_percent:0.5
  }},
  balanced: {label:'Balanced', settings:{...quality, model:sftInt8, width:1920, height:1088}},
  cinematic: {label:'Cinematic', settings:{
    ...quality, model:'moss_image_sft_bf16.safetensors', width:2560, height:1088
  }}
};

export function applyPreset(settings, key) {
  if (!Object.hasOwn(presets,key)) throw new Error('Choose a MOSS preset.');
  return {...settings, ...presets[key].settings};
}

// Only offer links to known Comfy-Org files. Imported graphs never supply URLs.
const modelFolders = new Map([
  ...['base_bf16','base_int8_convrot','sft_bf16','sft_int8_convrot']
    .map(variant => ['moss_image_' + variant + '.safetensors','diffusion_models']),
  [common.encoder, 'text_encoders'], ['qwen3.5_9b_int8_convrot.safetensors','text_encoders'],
  [quality.vae, 'vae'], [presets.quick.settings.vae, 'vae']
]);
export function modelDownload(filename) {
  const name = String(filename).split(/[\\/]/).pop();
  const directory = modelFolders.get(name);
  if (!directory) return null;
  return {name, directory, url:'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/' + directory + '/' + name};
}

export function memoryWarning({width, height, batch, model}) {
  const causes = [];
  if (width * height > 1024 * 1024) causes.push('large canvas');
  if (batch > 1) causes.push('batch of ' + batch);
  if (/bf16/i.test(model)) causes.push('BF16 model');
  if (!causes.length) return '';
  return 'Higher memory use (' + causes.join(', ') + '). If needed, try INT8 at 768 × 768 with one image.';
}

// Validate project data before changing the form. The generation path also
// checks the active ComfyUI installation for the available nodes and files.
function relativePath(value) {
  return !/[\x00-\x1f\x7f:*?"<>|]/.test(value) &&
    value.split(/[\\/]/).every(p => p.trim() && !/[. ]$/.test(p));
}
const numbers = {
  width:[16,16384,16], height:[16,16384,16], batch:[1,4096,1],
  seed:[0,Number.MAX_SAFE_INTEGER,1], steps:[1,10000,1], cfg:[0,100], shift:[0,100],
  denoise:[0,1], img2img_denoise:[0.05,0.95,0.05], start_percent:[0,1], end_percent:[0,1],
  source_width:[0,Number.MAX_SAFE_INTEGER,1], source_height:[0,Number.MAX_SAFE_INTEGER,1]
};
export function validateSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Missing Studio settings.');
  const settings = {};
  const fail = key => { throw new Error('Invalid or unsupported Studio setting: ' + key + '.'); };
  for (const key of projectKeys) {
    if (!Object.hasOwn(value,key)) fail(key);
    const v = value[key];
    if (Object.hasOwn(numbers,key)) {
      const [min,max,step] = numbers[key];
      if (!Number.isFinite(v) || v < min || v > max ||
          (step >= 1 && (!Number.isSafeInteger(v) || v % step !== 0)) ||
          (step < 1 && Math.abs(v / step - Math.round(v / step)) > 1e-8)) fail(key);
    } else if (typeof v !== 'string' || v.includes('\0')) fail(key);
    settings[key] = v;
  }
  if (!settings.prompt.trim()) fail('prompt');
  if (!['img2img','txt2img'].includes(settings.mode)) fail('mode');
  if (!['center','disabled'].includes(settings.crop)) fail('crop');
  if (!['nearest-exact','bilinear','area','bicubic','lanczos'].includes(settings.resize_method)) fail('resize_method');
  if (settings.encoder_type !== 'moss_image') fail('encoder_type');
  for (const key of ['weight_dtype','encoder_device','sampler','scheduler','sampling']) {
    if (!/^[\w.+-]{1,128}$/.test(settings[key])) fail(key);
  }
  for (const key of ['single_layers','double_layers']) {
    const layers = settings[key].trim();
    if (layers && !layers.split(',').every(s => /^\d{1,4}$/.test(s.trim()))) fail(key);
  }
  if (settings.start_percent > settings.end_percent) fail('layer guidance range');
  for (const key of ['model','encoder','vae','prefix']) {
    if (!relativePath(settings[key])) fail(key);
  }
  if (!/moss[_-]image/i.test(settings.model)) fail('model');
  if (!/qwen3[._]5/i.test(settings.encoder)) fail('encoder');
  if (!/flux2/i.test(settings.vae)) fail('vae');
  if (settings.mode === 'img2img' || settings.source_image) {
    if (!relativePath(settings.source_image) || !/\.(png|webp|jpe?g)$/i.test(settings.source_image)) fail('source_image');
  }
  return settings;
}

// Match by connections, not by node order or IDs. In particular, the two
// CLIPTextEncode nodes have different meanings at the sampler's input slots.
function matchNodes(data, template) {
  const invalid = () => { throw new Error('This workflow does not match the native Studio MOSS graph. Check its nodes and links.'); };
  const active = n => !['Note','MarkdownNote'].includes(n.type);
  const expected = template.nodes.filter(active);
  if (data.links.length !== template.links.length || data.nodes.some(n => !n || typeof n.type !== 'string')) invalid();
  const nodes = data.nodes.filter(active);
  const byId = new Map(nodes.map(n => [n.id,n]));
  const validId = id => Number.isSafeInteger(id) || (typeof id === 'string' && id.length > 0);
  if (byId.size !== expected.length || nodes.length !== expected.length ||
      nodes.some(n => !validId(n.id) || (n.mode != null && n.mode !== 0))) invalid();
  const links = data.links.map(l => Array.isArray(l) ? l :
    [l?.id,l?.origin_id,l?.origin_slot,l?.target_id,l?.target_slot,l?.type]);
  if (new Set(links.map(l => l[0])).size !== links.length || links.some(l => !validId(l[0]))) invalid();
  const matched = new Map();
  function visit(id, node) {
    if (matched.has(id)) {
      if (matched.get(id) !== node) invalid();
      return;
    }
    const target = expected.find(n => n.id === id);
    if (!node || node.type !== target.type) invalid();
    matched.set(id,node);
    for (const [,from,out,to,slot,type] of template.links) {
      if (to !== id) continue;
      const link = links.find(l => l[3] === node.id && l[4] === slot);
      if (!link || link[2] !== out || link[5] !== type) invalid();
      const source = byId.get(link[1]);
      const input = node.inputs?.[slot];
      if (node.inputs && (input?.link !== link[0] || input?.name !== target.inputs[slot].name)) invalid();
      if (source?.outputs && !source.outputs[out]?.links?.includes?.(link[0])) invalid();
      visit(from,source);
    }
  }
  visit(18,nodes.find(n => n.type === 'SaveImage'));
  if (new Set(matched.values()).size !== expected.length) invalid();
  return matched;
}

// Accept a UI workflow, never an API prompt. Read only whitelisted controls
// and build the actual API request later using Studio's own trusted template.
export function importWorkflow(data, graph) {
  if (!Array.isArray(data?.nodes) || !Array.isArray(data?.links)) {
    throw new Error('Choose a MOSS workflow JSON exported from Studio or ComfyUI.');
  }
  const settings = defaults(graph);
  const imageMode = data.nodes.some(n => n?.type === 'LoadImage');
  const template = imageMode ? imageToImageGraph(graph,{...settings,source_image:'source.png'}) : graph;
  const nodes = matchNodes(data,template);
  function widget(id,name,fallback) {
    const node = nodes.get(id);
    const values = node.widgets_values;
    const named = node.widgets_values_named;
    let v;
    if (Array.isArray(values)) {
      // Standard ComfyUI exports may have no named widgets. KSampler's
      // control_after_generate is a UI widget, absent in some versions.
      let order = Object.keys(template.nodes.find(n => n.id === id).widgets_values_named);
      if (node.type === 'KSampler' && values.length === 6 && typeof values[1] === 'number') {
        order = order.filter(k => k !== 'control_after_generate');
      }
      v = values[order.indexOf(name)];
    } else if (values && Object.hasOwn(values,name)) v = values[name];
    if (named && Object.hasOwn(named,name)) {
      if (v !== undefined && v !== named[name]) throw new Error('Conflicting workflow values for ' + name + '.');
      v = named[name];
    }
    if (v === undefined && fallback === undefined) throw new Error('Missing workflow value: ' + name + '.');
    return v === undefined ? fallback : v;
  }
  for (const [key,[id,name]] of Object.entries(fields)) {
    if (imageMode && id === 6) continue;
    const optional = ['encoder_device','sampling','weight_dtype'].includes(key);
    settings[key] = widget(id,name,optional ? settings[key] : undefined);
  }
  if (imageMode) {
    const metadata = data.extra?.moss_studio;
    Object.assign(settings, {
      mode:'img2img', source_image:widget(21,'image'), width:widget(22,'width'), height:widget(22,'height'),
      crop:widget(22,'crop'), resize_method:widget(22,'upscale_method'), batch:widget(24,'amount'),
      source_width:metadata?.source_width ?? 0, source_height:metadata?.source_height ?? 0,
      img2img_denoise:settings.denoise, denoise:metadata?.text_denoise ?? defaults(graph).denoise
    });
  }
  return validateSettings(settings);
}

export function defaults(graph) {
  return {...Object.fromEntries(Object.entries(fields).map(([key, [id, name]]) =>
    [key, graph.nodes.find(n => n.id === id).widgets_values_named[name]])), ...experimentalDefaults};
}

export function patchGraph(graph, settings) {
  const copy = structuredClone(graph);
  for (const [key, [id, name]] of Object.entries(fields)) {
    if (settings[key] === undefined) continue;
    const node = copy.nodes.find(n => n.id === id);
    const names = Object.keys(node.widgets_values_named || {});
    const index = names.indexOf(name);
    if (index < 0) throw new Error(`Missing workflow widget: ${id}.${name}`);
    node.widgets_values_named[name] = settings[key];
    if (node.widgets_values) node.widgets_values[index] = settings[key];
  }
  const byId = id => copy.nodes.find(n => n.id === id);
  const values = id => byId(id).widgets_values_named;
  for (const id of [1,2,3]) {
    const node = byId(id);
    const file = modelDownload(node.widgets_values[0]);
    if (file) node.properties.models = [file];
    else delete node.properties.models;
  }
  const {width,height,batch_size} = values(6);
  const {steps,cfg,sampler_name,scheduler} = values(16);
  byId(6).title = width + ' × ' + height + ' · Batch ' + batch_size;
  byId(15).title = 'AuraFlow · Shift ' + values(15).shift + ' · ' + values(15).sampling;
  byId(16).title = steps + ' steps · CFG ' + cfg + ' · ' + sampler_name + ' / ' + scheduler;
  byId(13).title = 'Negative branch · Layer guidance';
  byId(2).title = '02 · Qwen 3.5 text encoder';
  byId(4).title = 'Positive prompt';
  byId(5).title = 'Negative prompt (optional)';
  return copy;
}

export function validateValue(value, spec, label) {
  const [kind, options = {}] = spec;
  const choices = Array.isArray(kind) ? kind : kind === 'COMBO' ? options?.options : undefined;
  if (Array.isArray(choices)) {
    if (!choices.includes(value)) throw new Error(`${label}: selected value is unavailable in ComfyUI (${value}).`);
  } else if (kind === 'INT' || kind === 'FLOAT') {
    if (!Number.isFinite(value) || (kind === 'INT' && !Number.isSafeInteger(value)))
      throw new Error(`${label}: enter a valid ${kind === 'INT' ? 'whole number' : 'number'}.`);
    if (options.min !== undefined && value < options.min) throw new Error(`${label}: minimum is ${options.min}.`);
    if (options.max !== undefined && value > options.max) throw new Error(`${label}: maximum is ${options.max}.`);
  } else if (kind === 'STRING' && typeof value !== 'string') {
    throw new Error(`${label}: expected text.`);
  }
}

export function compileWorkflow(graph, settings, schema) {
  const mode = settings.mode || 'txt2img';
  if (!['txt2img','img2img'].includes(mode)) throw new Error('Choose Text to image or Experimental image to image.');
  const workflow = mode === 'img2img' ? imageToImageGraph(patchGraph(graph,settings),settings) : patchGraph(graph, settings);
  const links = new Map(workflow.links.map(link => [link[0], link]));
  const prompt = {};
  for (const node of workflow.nodes) {
    if (node.type === 'Note') continue;
    const info = schema[node.type];
    if (!info) throw new Error(`ComfyUI is missing ${node.type}. Update ComfyUI core before generating.`);
    const required = info.input?.required || {};
    const specs = {...required, ...info.input?.optional};
    const inputs = {};
    for (const [name, spec] of Object.entries(specs)) {
      const input = (node.inputs || []).find(item => item.name === name);
      if (input?.link != null) {
        const link = links.get(input.link);
        if (!link) throw new Error(`Broken workflow connection: ${node.id}.${name}`);
        inputs[name] = [String(link[1]), link[2]];
      } else if (Object.hasOwn(node.widgets_values_named || {}, name)) {
        inputs[name] = node.widgets_values_named[name];
        validateValue(inputs[name], spec, `${node.type} / ${name}`);
      } else if (Object.hasOwn(required, name)) {
        if (spec[1]?.default !== undefined) inputs[name] = spec[1].default;
        else throw new Error(`The installed ${node.type} needs a new input: ${name}. This workflow needs updating.`);
      }
    }
    prompt[String(node.id)] = {class_type: node.type, inputs, _meta: {title: node.title || node.type}};
  }
  if (!String(settings.prompt ?? '').trim()) throw new Error('Describe the image you want to create.');
  for (const name of ['width', 'height']) {
    if (settings[name] % 16) throw new Error('Image width and height must be multiples of 16.');
  }
  if (settings.start_percent > settings.end_percent) throw new Error('Layer guidance start must be before its end.');
  return {prompt, workflow};
}

export function imageToImageGraph(workflow, settings) {
  if (typeof settings.source_image !== 'string' || !settings.source_image.trim())
    throw new Error('Upload a source image for Experimental image to image.');
  if (!Number.isFinite(settings.img2img_denoise) || settings.img2img_denoise <= 0 || settings.img2img_denoise >= 1)
    throw new Error('Experimental image-to-image change strength must be greater than 0 and less than 1.');
  const node = (id,type,title,pos,inputs,outputs,values) => ({id,type,title,pos,size:[300,220],flags:{},mode:0,
    inputs,outputs,properties:{'Node name for S&R':type},widgets_values:Object.values(values),widgets_values_named:values});
  const connection = (name,type,link) => ({name,type,link});
  const widget = (name,type) => ({name,type,link:null,widget:{name}});
  const output = (name,type,links) => ({name,type,links});
  const copy = structuredClone(workflow);
  copy.nodes = copy.nodes.filter(n => n.id !== 6);
  copy.links = copy.links.filter(l => l[0] !== 20);
  copy.nodes.push(
    node(21,'LoadImage','Experimental · source image',[10,1080],
      [widget('image','COMBO')],[output('IMAGE','IMAGE',[24]),output('MASK','MASK',[])],
      {image:settings.source_image}),
    node(22,'ImageScale','Resize · ' + settings.width + ' × ' + settings.height,[370,1080],
      [connection('image','IMAGE',24),widget('upscale_method','COMBO'),widget('width','INT'),widget('height','INT'),widget('crop','COMBO')],
      [output('IMAGE','IMAGE',[25])],{upscale_method:settings.resize_method || 'lanczos',width:settings.width,height:settings.height,crop:settings.crop || 'center'}),
    node(23,'VAEEncode','Encode with the same MOSS VAE',[730,1080],
      [connection('pixels','IMAGE',25),connection('vae','VAE',26)],
      [output('LATENT','LATENT',[27])],{}),
    node(24,'RepeatLatentBatch','Source latent · Batch ' + settings.batch,[1090,1080],
      [connection('samples','LATENT',27),widget('amount','INT')],
      [output('LATENT','LATENT',[20])],{amount:settings.batch})
  );
  copy.links.push([24,21,0,22,0,'IMAGE'],[25,22,0,23,0,'IMAGE'],[26,3,0,23,1,'VAE'],
    [27,23,0,24,0,'LATENT'],[20,24,0,16,3,'LATENT']);
  const vae = copy.nodes.find(n=>n.id===3);
  vae.outputs[0].links = [...(vae.outputs[0].links || []),26];
  const sampler = copy.nodes.find(n=>n.id===16);
  sampler.widgets_values_named.denoise = settings.img2img_denoise;
  sampler.widgets_values[Object.keys(sampler.widgets_values_named).indexOf('denoise')] = settings.img2img_denoise;
  copy.last_node_id = 24; copy.last_link_id = 27;
  // Recompute topological order after replacing the empty latent source.
  const pending = new Set(copy.nodes.map(n=>n.id)), assigned = new Set(); let order=0;
  while(pending.size) {
    let progressed=false;
    for(const n of copy.nodes) if(pending.has(n.id)) {
      const parents=copy.links.filter(l=>l[3]===n.id).map(l=>l[1]);
      if(parents.every(id=>assigned.has(id))) {n.order=order++;pending.delete(n.id);assigned.add(n.id);progressed=true;}
    }
    if(!progressed) throw new Error('The experimental workflow has a cycle or missing node.');
  }
  copy.groups.push({id:5,title:'EXPERIMENTAL IMAGE TO IMAGE · source → resize → VAE encode',
    bounding:[-15,1020,1440,330],color:'#8b6f40',flags:{}});
  copy.extra = {...copy.extra,moss_studio:{version:'1.2.0',mode:'img2img',source_image:settings.source_image,
    source_width:settings.source_width, source_height:settings.source_height, text_denoise:settings.denoise,
    denoise:settings.img2img_denoise,notes:'Latent image-to-image; not an edit-trained instruction model.'}};
  return copy;
}

export function historyResult(history, promptId) {
  const item = history[promptId];
  if (!item) return null;
  const messages = item.status?.messages || [];
  const problem = messages.find(([type]) => ['execution_error', 'execution_interrupted'].includes(type));
  if (problem) return {state: problem[0] === 'execution_interrupted' ? 'cancelled' : 'error',
    message: problem[1]?.exception_message || problem[0], item};
  if (item.status?.status_str === 'error') return {state: 'error', message: 'ComfyUI reported an execution error.', item};
  if (!item.status?.completed) return {state: 'waiting', item};
  const images = item.outputs?.['18']?.images || [];
  return images.length ? {state: 'complete', images, item} :
    {state: 'error', message: 'The job finished without a saved image. Check node 18 in ComfyUI.', item};
}

export function randomSeed() {
  const words = crypto.getRandomValues(new Uint32Array(2));
  return (words[0] & 0x1fffff) * 4294967296 + words[1];
}
