import { createHash } from 'node:crypto';
import { cp, mkdir, writeFile } from 'node:fs/promises';

const vision = new URL('../node_modules/@mediapipe/tasks-vision/', import.meta.url);
const out = new URL('../static/photo-model/', import.meta.url);
const model = await fetch('https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task');
if (!model.ok) throw new Error(model.statusText);
const data = Buffer.from(await model.arrayBuffer());
if (createHash('sha256').update(data).digest('hex') !== '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a')
    throw new Error('Unexpected pose model checksum');
await mkdir(out, {recursive:true});
for (const name of ['vision_bundle.mjs','wasm'])
    await cp(new URL(name,vision),new URL(name,out),{recursive:true});
await writeFile(new URL('pose.task',out),data);
