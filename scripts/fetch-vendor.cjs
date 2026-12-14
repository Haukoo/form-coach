// Downloads the MediaPipe runtime + pose models into vendor/ (gitignored) so the app works
// offline and can be published as a claude.ai page. Models are also stored base64 in .txt
// because that host only serves known file types.
const fs = require('fs'), path = require('path');
const V = '0.10.14', CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${V}`;
const out = path.join(__dirname, '..', 'vendor');
const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return Buffer.from(await r.arrayBuffer()); };
(async () => {
  fs.mkdirSync(path.join(out, 'wasm'), { recursive: true }); fs.mkdirSync(path.join(out, 'models'), { recursive: true });
  const bundle = await get(`${CDN}/vision_bundle.mjs`);
  fs.writeFileSync(path.join(out, 'vision_bundle.mjs'), bundle); fs.writeFileSync(path.join(out, 'vision_bundle.js'), bundle);
  for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm'])
    fs.writeFileSync(path.join(out, 'wasm', f), await get(`${CDN}/wasm/${f}`));
  for (const m of ['lite', 'full']) {
    const b = await get(`https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${m}/float16/latest/pose_landmarker_${m}.task`);
    fs.writeFileSync(path.join(out, 'models', `pose_landmarker_${m}.task`), b);
    fs.writeFileSync(path.join(out, 'models', `pose_landmarker_${m}.b64.txt`), b.toString('base64'));
  }
  console.log('vendor/ ready');
})().catch((e) => { console.error(e); process.exit(1); });
