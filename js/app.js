// Form Coach UI. The analysis itself lives in ../analysis.js (window.TTAnalysis).
const A = window.TTAnalysis;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '–');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- environment ----------
const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const isLocalHost = ['localhost', '127.0.0.1'].includes(location.hostname);
const inFrame = (() => { try { return window.top !== window; } catch { return true; } })();
const isPhone = /iPhone|iPad|Android/i.test(navigator.userAgent);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

// ---------- state ----------
const video = $('video'), overlay = $('overlay'), ctx = overlay.getContext('2d');
const state = { mode: 'forehand', hand: 'right', style: 'topspin' };
let frames = [], result = null, clipId = null, snapCache = new Map();
let ref = null; // { name, frames?, result }
let busy = false, cancelReq = false, camStream = null, recorder = null, liveLoop = false, recTimer = null;

const BONES = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28],[27,29],[29,31],[27,31],[28,30],[30,32],[28,32]];
const FILM = {
  forehand: ['Film <b>from the front, slightly toward your forehand side</b> (about 45°), at chest height, 3–4 m away.', 'Keep your <b>whole body</b> in frame for every stroke, from head to feet.', 'Use <b>60 fps</b> if your phone can (iPhone: Settings → Camera → Record Video). Fast swings blur at 30 fps.', 'Record <b>8+ forehands</b> in a row (multiball or a steady rally) for reliable medians and a consistency score.'],
  stance: ['Film <b>from the front</b> (your opponent’s side) at hip height, 3–4 m away.', 'Include your <b>feet</b>: stance width and heel lift depend on them.', 'Mix standing ready with <b>side-to-side footwork</b>, such as the Falkenberg drill.'],
  serve: ['Film <b>side-on</b> from your free-hand side, so the toss is clearly visible.', 'Keep your <b>free hand</b> in frame from the still palm until after contact.', 'Leave a <b>2-second pause</b> between serves so each is detected separately.', 'Use <b>60 fps</b> for better toss-height estimates.'],
};
const CHECKS = {
  forehand: ['Elbow angle at contact, knee bend, shoulder and hip rotation', 'Low-to-high swing path and follow-through', 'Kinetic chain: do hips lead shoulders, then arm?', 'Weight transfer and free-arm balance', 'Tempo, recovery to ready, consistency'],
  stance: ['Stance width relative to your shoulders', 'Knee bend and forward lean', 'Hips centred between your feet', 'On the balls of your feet', 'Staying low while you move'],
  serve: ['Toss height (16 cm legal minimum, estimated)', 'Palm still before the toss; toss straight up', 'Hitting the ball as it falls', 'Free arm out of the way at contact', 'Getting low; serve phases'],
};
const GROUPS = [
  { title: 'Technique', ids: ['elbow', 'knee', 'shoulderTurn', 'hipTurn', 'lowHigh', 'finish', 'across', 'weightTransfer', 'freeArm', 'width', 'lean', 'balance', 'balls', 'moveKnee', 'toss', 'still', 'vertical', 'timing'] },
  { title: 'Timing & kinetic chain', ids: ['sequencing', 'tempo', 'recovery', 'consistency'] },
  { title: 'Information', ids: ['speed'] },
];
const SEQ_LABEL = ['Arm first', 'All at once', 'Hips → shoulders → arm'];

// ---------- pose model ----------
let FilesetResolver, PoseLandmarker, localVendor = false, landmarker = null, landmarkerModel = null, lastTs = 0;
async function loadVision() {
  if (PoseLandmarker) return;
  try { localVendor = location.protocol !== 'file:' && (await fetch('vendor/wasm/vision_wasm_internal.js', { method: 'HEAD' })).ok; } catch { localVendor = false; }
  try {
    if (!localVendor) throw new Error('no local vendor');
    ({ FilesetResolver, PoseLandmarker } = await import(new URL('../vendor/vision_bundle.js', import.meta.url).href));
  } catch {
    ({ FilesetResolver, PoseLandmarker } = await import(CDN + '/vision_bundle.mjs'));
  }
}
const MODEL_URL = (m) => `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${m}/float16/latest/pose_landmarker_${m}.task`;
async function modelSource(m) {
  if (!localVendor || m === 'heavy') return { modelAssetPath: MODEL_URL(m) };
  const res = await fetch(`vendor/models/pose_landmarker_${m}.b64.txt`);
  if (!res.ok) return { modelAssetPath: MODEL_URL(m) };
  const bin = atob((await res.text()).trim()), buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return { modelAssetBuffer: buf };
}
async function getLandmarker() {
  const m = $('model').value;
  if (landmarker && landmarkerModel === m) return landmarker;
  setStatus('Loading the pose model (only slow the first time)…');
  if (landmarker) landmarker.close();
  await loadVision();
  const vision = await FilesetResolver.forVisionTasks(localVendor ? new URL('vendor/wasm', location.href).href : CDN + '/wasm');
  const src = await modelSource(m);
  const opts = (delegate) => ({ baseOptions: { ...src, delegate }, runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
  try { landmarker = await PoseLandmarker.createFromOptions(vision, opts('GPU')); }
  catch (e) { console.warn('GPU delegate failed, using CPU', e); landmarker = await PoseLandmarker.createFromOptions(vision, opts('CPU')); }
  landmarkerModel = m;
  return landmarker;
}
const nextTs = () => (lastTs = Math.max(lastTs + 1, Math.round(performance.now())));
const plain = (arr) => (arr ? arr.map((p) => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility })) : null);

// ---------- UI basics ----------
function setStatus(text, progress) {
  $('statusText').textContent = text;
  $('bar').hidden = progress == null;
  if (progress != null) $('bar').firstElementChild.style.width = Math.round(Math.max(0, Math.min(1, progress)) * 100) + '%';
}
function setStep(n) {
  [1, 2, 3].forEach((i) => { const el = $('step' + i); el.classList.toggle('on', i === n); el.classList.toggle('done', i < n); });
}
function setButtons() {
  $('cancelBtn').hidden = !busy;
  for (const id of ['file', 'camBtn', 'reBtn', 'recBtn', 'refFile', 'model', 'rate', 'refHand', 'useSaved']) $(id).disabled = busy;
  document.querySelectorAll('.seg button').forEach((b) => (b.disabled = busy));
  document.body.classList.toggle('busy', busy);
}
window.addEventListener('unhandledrejection', (e) => { console.error(e.reason); setStatus('Something went wrong: ' + ((e.reason && e.reason.message) || e.reason) + '. Try reloading the page.'); busy = false; setButtons(); });

if (!isLocalHost) document.querySelector('#model option[value="heavy"]')?.remove();
if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) || inFrame) $('camBtn').hidden = true;
if (isPhone) { $('uploadLabel').textContent = 'Upload or record video'; $('model').value = 'lite'; }

function seg(id, key, onChange) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || busy) return;
    [...$(id).children].forEach((c) => c.classList.toggle('on', c === b));
    state[key] = b.dataset.v; onChange();
  });
}
const settingChanged = () => { renderSideInfo(); if (frames.length && !busy) runAnalysis(); };
seg('mode', 'mode', settingChanged); seg('hand', 'hand', settingChanged); seg('style', 'style', settingChanged);
function renderSideInfo() {
  $('styleField').hidden = state.mode !== 'forehand';
  $('filmTips').innerHTML = FILM[state.mode].map((s) => `<li>${s}</li>`).join('');
  $('checks').innerHTML = CHECKS[state.mode].map((s) => `<li>${s}</li>`).join('');
  $('tabStrokes').textContent = state.mode === 'serve' ? 'Serves' : 'Strokes';
}
renderSideInfo();

document.querySelector('.tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]'); if (!b) return;
  showTab(b.dataset.tab);
});
function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => { b.classList.toggle('on', b.dataset.tab === name); b.setAttribute('aria-selected', b.dataset.tab === name); });
  document.querySelectorAll('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + name));
  if (name === 'history') renderHistory();
  if (name === 'compare') renderCompareControls();
}
$('printBtn').addEventListener('click', () => window.print());
for (const id of ['file', 'refFile']) {
  const lab = $(id).closest('label');
  lab.tabIndex = 0; lab.setAttribute('role', 'button');
  lab.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !busy) { e.preventDefault(); $(id).click(); } });
}

// ---------- drawing ----------
function fitOverlay() {
  if (!video.videoWidth) return;
  const r = video.getBoundingClientRect(), sr = $('stage').getBoundingClientRect();
  const scale = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const w = video.videoWidth * scale, h = video.videoHeight * scale;
  Object.assign(overlay.style, { left: (r.left - sr.left + (r.width - w) / 2) + 'px', top: (r.top - sr.top + (r.height - h) / 2) + 'px', width: w + 'px', height: h + 'px' });
  if (overlay.width !== video.videoWidth) { overlay.width = video.videoWidth; overlay.height = video.videoHeight; }
}
window.addEventListener('resize', () => { fitOverlay(); drawTimeline(); });
function drawSkeleton(c, lm, W, H, hand) {
  if (!lm) return;
  const u = Math.max(1.5, W / 420);
  const play = hand === 'left' ? [11, 13, 15] : [12, 14, 16];
  const free = hand === 'left' ? [12, 14, 16] : [11, 13, 15];
  c.lineCap = 'round';
  for (const [a, b] of BONES) {
    const p = lm[a], q = lm[b];
    if ((p.visibility ?? 1) < 0.3 || (q.visibility ?? 1) < 0.3) continue;
    c.strokeStyle = play.includes(a) && play.includes(b) ? '#ff6a3d' : free.includes(a) && free.includes(b) ? '#4da3ff' : 'rgba(255,255,255,.88)';
    c.lineWidth = u * 1.7;
    c.beginPath(); c.moveTo(p.x * W, p.y * H); c.lineTo(q.x * W, q.y * H); c.stroke();
  }
  for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
    const p = lm[i]; if ((p.visibility ?? 1) < 0.3) continue;
    c.fillStyle = play.includes(i) ? '#ff6a3d' : '#fff';
    c.beginPath(); c.arc(p.x * W, p.y * H, u * 2.1, 0, Math.PI * 2); c.fill();
  }
}
function drawPose(lm, label) {
  fitOverlay();
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  drawSkeleton(ctx, lm, overlay.width, overlay.height, state.hand);
  if (label) { const u = Math.max(2, overlay.width / 400); ctx.font = `700 ${u * 9}px system-ui`; ctx.fillStyle = '#ff6a3d'; ctx.fillText(label, u * 8, overlay.height - u * 10); }
}
function frameAt(list, time) {
  if (!list.length) return null;
  let lo = 0, hi = list.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (list[m].t < time) lo = m; else hi = m; }
  return Math.abs(list[lo].t - time) < Math.abs(list[hi].t - time) ? list[lo] : list[hi];
}
function markerLabelAt(time) {
  const m = result?.markers?.find((m) => m.kind === 'hit' && Math.abs(m.t - time) < 0.07);
  return m ? 'Contact ' + m.label.replace('hit ', '#') : '';
}
function reviewTick() {
  if (busy || camStream) return;
  const f = frameAt(frames, video.currentTime);
  drawPose(f && f.lm, markerLabelAt(video.currentTime));
  drawTimeline();
}
function reviewLoop() { reviewTick(); if (!video.paused && !busy && !camStream) video.requestVideoFrameCallback(reviewLoop); }
video.addEventListener('play', () => { if (!busy && !camStream) video.requestVideoFrameCallback(reviewLoop); });
video.addEventListener('seeked', reviewTick);

// ---------- loading video ----------
function once(el, ev, ms = 15000) {
  return new Promise((resolve) => {
    const t = setTimeout(() => { el.removeEventListener(ev, h); resolve(false); }, ms);
    const h = () => { clearTimeout(t); resolve(true); };
    el.addEventListener(ev, h, { once: true });
  });
}
async function openInVideo(v, blob) {
  releaseVideo(v);
  v.srcObject = null;
  v.src = URL.createObjectURL(blob);
  const ok = await new Promise((resolve) => {
    const done = (r) => { clearTimeout(timer); v.removeEventListener('loadeddata', onOk); v.removeEventListener('error', onErr); resolve(r); };
    const onOk = () => done(v.videoWidth > 0);
    const onErr = () => done(false);
    const timer = setTimeout(() => done(v.readyState >= 2 && v.videoWidth > 0), 15000);
    v.addEventListener('loadeddata', onOk); v.addEventListener('error', onErr);
    v.load();
  });
  if (!ok) { releaseVideo(v); return false; }
  if (!Number.isFinite(v.duration)) { // MediaRecorder webm: duration unknown until we seek to the end
    v.currentTime = 1e9; await once(v, 'durationchange', 5000);
    v.currentTime = 0; await once(v, 'seeked', 5000);
  }
  return true;
}
function releaseVideo(v) {
  const src = v.getAttribute('src');
  if (src && src.startsWith('blob:')) URL.revokeObjectURL(src);
  if (src) { v.removeAttribute('src'); v.load(); }
}
function showVideo(on) { $('drop').hidden = on; video.hidden = !on; }

// One operation at a time (load, track, snapshots, reference). Settings are locked meanwhile.
let opId = 0;
async function locked(fn) {
  if (busy) return false;
  busy = true; cancelReq = false; const my = ++opId; setButtons();
  try { await fn(my); return true; }
  finally { busy = false; setButtons(); }
}

async function loadBlob(blob, isRecording, converted) {
  stopCamera();
  let needsConvert = false;
  await locked(async () => {
    frames = []; result = null; snapCache = new Map();
    $('results').hidden = true; $('timeline').hidden = true; $('printBtn').hidden = true;
    clipId = (blob.name || 'recording') + ':' + blob.size;
    setStep(2); showVideo(true);
    setStatus('Loading video…');
    if (!(await openInVideo(video, blob))) {
      showVideo(false); $('reBtn').hidden = true;
      if (!converted && !isRecording) { needsConvert = true; return; }
      setStatus('This video can’t be played even after conversion. Try exporting it from your phone as MP4.');
      return;
    }
    fitOverlay();
    $('reBtn').hidden = false;
    await trackMainLocked();
  });
  if (needsConvert) await convertAndLoad(blob);
  else if (frames.length && !cancelReq) await runAnalysis();
}
$('file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f && !busy) loadBlob(f); });
const stage = $('stage');
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('dragging'); });
stage.addEventListener('dragleave', () => stage.classList.remove('dragging'));
stage.addEventListener('drop', (e) => { e.preventDefault(); stage.classList.remove('dragging'); const f = e.dataTransfer.files[0]; if (f && !busy) loadBlob(f); });
$('reBtn').addEventListener('click', async () => {
  if (busy || !video.src) return;
  snapCache = new Map();
  await locked(() => trackMainLocked());
  if (frames.length && !cancelReq) await runAnalysis();
});
$('model').addEventListener('change', () => { if (frames.length) setStatus('Model changed. Press "Re-track video" to run it with the new model.'); });
$('cancelBtn').addEventListener('click', () => { cancelReq = true; });

// unplayable files (e.g. HEVC on Windows Chrome): convert with the local helper when it is running
async function converterAvailable() {
  if (!isLocalHost) return false;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 3000);
    const r = await fetch('/api/health', { signal: ctl.signal }); clearTimeout(t);
    return r.ok && (await r.json()).ffmpeg === true;
  } catch { return false; }
}
async function convertAndLoad(file) {
  const name = file.name ? '"' + file.name + '"' : 'This video';
  if (!(await converterAvailable())) {
    setStatus(isLocalHost
      ? name + ' uses a format this browser can’t play (iPhones record HEVC). Start the app with "Start Form Coach.cmd" to convert it automatically, or set iPhone Settings → Camera → Formats → "Most Compatible".'
      : name + ' uses a format this browser can’t play (often iPhone HEVC on Windows). Open this page on your iPhone or Mac in Safari, use Microsoft Edge, or export the clip as MP4 (H.264). On iPhone: Settings → Camera → Formats → "Most Compatible".');
    return;
  }
  let mp4 = null;
  await locked(async () => {
    $('cancelBtn').hidden = true;
    try {
      mp4 = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/convert'); xhr.responseType = 'blob';
        xhr.upload.onprogress = (e) => e.lengthComputable && setStatus('Converting video: sending to the converter…', (e.loaded / e.total) * 0.3);
        xhr.upload.onload = () => setStatus('Converting video to a format the browser can play…', 0.3);
        xhr.onload = async () => {
          if (xhr.status === 200) return resolve(xhr.response);
          let msg = 'HTTP ' + xhr.status; try { msg = JSON.parse(await xhr.response.text()).error || msg; } catch {}
          reject(new Error(msg));
        };
        xhr.onerror = () => reject(new Error('the converter stopped responding. Is the Form Coach window still open?'));
        xhr.send(file);
      });
    } catch (e) { setStatus('Couldn’t convert ' + name + ': ' + e.message); }
  });
  if (mp4) await loadBlob(new File([mp4], (file.name || 'video').replace(/\.[^.]+$/, '') + '.mp4', { type: 'video/mp4' }), false, true);
}

// ---------- tracking ----------
// Frame-accurate: step through the clip by seeking, so every frame is analysed however slow the device is.
async function probeFps(v) {
  if (!v.requestVideoFrameCallback) return 30;
  const samples = [];
  await new Promise((resolve) => {
    let first = null, done = false;
    const end = () => { if (!done) { done = true; v.pause(); resolve(); } };
    const cb = (now, m) => {
      if (done) return;
      if (first) samples.push((m.presentedFrames - first.presentedFrames) / Math.max(1e-6, m.mediaTime - first.mediaTime));
      else first = m;
      if (samples.length >= 8) return end();
      v.requestVideoFrameCallback(cb);
    };
    v.requestVideoFrameCallback(cb);
    v.playbackRate = 1;
    v.play().catch(end);
    setTimeout(end, 1500);
  });
  const fps = samples.filter(Number.isFinite).sort((a, b) => a - b)[samples.length >> 1];
  return Number.isFinite(fps) && fps > 10 ? Math.min(120, Math.round(fps)) : 30;
}
function frameReady(v) {
  return new Promise((resolve) => {
    let done = false; const fin = () => { if (!done) { done = true; resolve(); } };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(fin);
    setTimeout(fin, 120);
  });
}
async function trackVideo(v, { draw, label }) {
  const lmk = await getLandmarker();
  v.pause(); v.muted = true; v.controls = false;
  setStatus(label + ': checking frame rate…', 0);
  const fps = await probeFps(v);
  const every = Math.max(1, parseInt($('rate').value, 10) || 1);
  const step = every / fps, dur = v.duration;
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('the video length is unknown');
  const n = Math.max(1, Math.floor(dur / step));
  const out = [];
  const t0 = performance.now();
  let stalls = 0;
  for (let i = 0; i < n; i++) {
    if (cancelReq) break;
    const t = Math.min(dur - 0.001, (i + 0.5) * step);
    v.currentTime = t;
    if (!(await once(v, 'seeked', 5000))) { if (++stalls > 5) throw new Error('seeking in the video stalled'); continue; }
    await frameReady(v);
    let r;
    try { r = lmk.detectForVideo(v, nextTs()); } catch (e) { throw new Error('pose detection failed (' + e.message + ')'); }
    const lm = plain(r.landmarks[0]), w = plain(r.worldLandmarks[0]);
    out.push({ t, lm, w });
    if (draw) drawPose(lm);
    if (i % 3 === 0 || i === n - 1) {
      const el = (performance.now() - t0) / 1000, eta = (el / (i + 1)) * (n - i - 1);
      setStatus(label + '… frame ' + (i + 1) + ' of ' + n + ' (' + fps + ' fps' + (every > 1 ? ', every ' + every + 'nd' : '') + ') · about ' + Math.ceil(eta) + ' s left', (i + 1) / n);
    }
  }
  return out;
}
async function trackMainLocked() {
  try { frames = await trackVideo(video, { draw: true, label: 'Tracking your movement' }); }
  catch (e) { console.error(e); frames = []; setStatus('Tracking failed: ' + e.message + '. (An internet connection is needed the first time.)'); }
  finally { video.controls = true; }
  if (cancelReq) { setStatus('Cancelled.'); frames = []; }
}

// ---------- webcam ----------
$('camBtn').addEventListener('click', async () => {
  if (camStream) { stopCamera(); return; }
  try { camStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 }, facingMode: 'environment' }, audio: false }); }
  catch (e) { setStatus('Camera unavailable: ' + e.message); return; }
  frames = []; result = null; $('results').hidden = true; $('timeline').hidden = true;
  if (video.src) { URL.revokeObjectURL(video.src); video.removeAttribute('src'); }
  video.srcObject = camStream; video.controls = false; showVideo(true); setStep(2);
  await video.play();
  $('camBtn').textContent = 'Close webcam'; $('recBtn').hidden = false; $('reBtn').hidden = true;
  setStatus('Stand back until your whole body shows a skeleton, then press Record.');
  const lmk = await getLandmarker();
  setStatus('Stand back until your whole body shows a skeleton, then press Record.');
  liveLoop = true;
  const tick = () => {
    if (!liveLoop || !camStream) return;
    if (video.readyState >= 2) drawPose(plain(lmk.detectForVideo(video, nextTs()).landmarks[0]));
    requestAnimationFrame(tick);
  };
  tick();
});
function stopCamera() {
  liveLoop = false; clearTimeout(recTimer);
  if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; recorder.stop(); }
  recorder = null;
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  $('camBtn').textContent = 'Use webcam';
  $('recBtn').hidden = true; $('stopBtn').hidden = true; $('recDot').hidden = true; $('countdown').hidden = true;
}
$('recBtn').addEventListener('click', async () => {
  $('recBtn').hidden = true;
  const cd = $('countdown'); cd.hidden = false;
  for (const n of [3, 2, 1]) { cd.textContent = n; await sleep(1000); if (!camStream) return; }
  cd.hidden = true;
  const chunks = [];
  const mime = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
  recorder = new MediaRecorder(camStream, mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : undefined);
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => loadBlob(new Blob(chunks, { type: recorder.mimeType || 'video/webm' }), true);
  recorder.start(250);
  $('recDot').hidden = false; $('stopBtn').hidden = false;
  setStatus('Recording. Play your strokes; it stops automatically after 30 s.');
  recTimer = setTimeout(() => recorder && recorder.state === 'recording' && recorder.stop(), 30000);
});
$('stopBtn').addEventListener('click', () => { if (recorder && recorder.state === 'recording') recorder.stop(); });

// ---------- analysis ----------
async function runAnalysis() {
  const aspect = video.videoWidth / video.videoHeight || 16 / 9;
  result = A.analyze(frames, { mode: state.mode, hand: state.hand, style: state.style, aspect });
  $('results').hidden = false; $('timeline').hidden = false; $('printBtn').hidden = !result.ok;
  setStep(3);
  renderOverview(result);
  drawTimeline();
  if (result.ok) saveHistory(result);
  renderStrokes(result);
  if (ref?.result) renderComparison(); else $('compareOut').innerHTML = '';
  setStatus(result.ok ? 'Done. Press play to review with the skeleton drawn on, open the Strokes tab for key frames, or click the timeline.' : 'Analysis finished with problems (see below).');
  if (result.ok && result.items?.length) await captureSnapshots(result);
}

// ---------- overview ----------
const confLevel = (c) => (c === 'high' ? 3 : c === 'medium' ? 2 : c === 'low' ? 1 : 0);
function valueText(m) {
  if (m.id === 'sequencing' && Number.isFinite(m.value)) return esc(SEQ_LABEL[Math.round(m.value)] || fmt(m.value, 1));
  if (m.unit === '°') return fmt(m.value, m.digits) + '°';
  return fmt(m.value, m.digits) + (m.unit ? `<small>${esc(m.unit)}</small>` : '');
}
function metricCard(m) {
  const lvl = confLevel(m.confidence);
  const pill = m.status === 'na' ? 'n/a' : m.info ? 'info' : m.status;
  return `<div class="metric">
    <div class="top"><span class="lbl">${esc(m.label)}</span><span class="pill ${m.info ? 'info' : m.status}">${pill}</span></div>
    <div class="val">${valueText(m)}</div>
    <div class="tgt">Target: ${esc(m.target)}</div>
    ${m.note ? `<div class="note">${esc(m.note)}</div>` : ''}
    ${lvl ? `<div class="conf" title="${esc(m.confidenceReason || '')}"><span class="bars3 c${lvl}"><i></i><i></i><i></i></span>${esc(m.confidence)} confidence</div>` : ''}
  </div>`;
}
function renderOverview(r) {
  const q = r.quality?.warnings || [];
  $('quality').hidden = !q.length;
  $('quality').innerHTML = q.map((w) => `<div>⚠ ${esc(w)}</div>`).join('');
  $('failure').hidden = r.ok; $('failure').textContent = r.ok ? '' : r.reason;
  const score = r.ok ? r.score : null;
  $('score').textContent = score == null ? '–' : score;
  const arc = $('ringArc');
  arc.style.strokeDashoffset = 251.3 * (1 - (score || 0) / 100);
  arc.style.stroke = score >= 80 ? '#3ecf8e' : score >= 55 ? '#f5b83d' : '#ff5d5d';
  $('headline').textContent = r.ok ? r.headline : 'Couldn’t analyse this clip';
  $('countLabel').textContent = r.ok ? r.countLabel : 'See “How to film” for tips.';
  const chips = [];
  if (r.view) {
    const best = { forehand: 'diagonal', stance: 'front', serve: 'side' }[state.mode];
    chips.push(`<span class="chip ${r.view.kind === best ? 'good' : 'warn'}" title="${esc(r.view.note || '')}">Camera: ${esc(r.view.kind)}${r.view.kind === best ? ' · ideal' : ' · ' + esc(best) + ' is best'}</span>`);
  }
  if (r.quality) chips.push(`<span class="chip">${Math.round(r.quality.fps)} fps analysed</span>`, `<span class="chip">${Math.round(r.quality.detected * 100)}% of frames tracked</span>`);
  $('chips').innerHTML = chips.join('');

  const focus = r.ok ? r.focus || [] : [];
  $('focusWrap').hidden = !r.ok;
  $('focus').innerHTML = focus.length
    ? focus.map((f, i) => `<div class="card ${f.status}"><div class="n">#${i + 1} · ${esc(f.metric)}</div><h4>${esc(f.issue)}</h4><p>${esc(f.fix)}</p><div class="drill"><b>Drill:</b> ${esc(f.drill)}</div></div>`).join('')
    : (r.metrics || []).some((m) => m.status === 'warn' || m.status === 'bad')
      ? '<div class="card"><h4>No confident issues to fix</h4><p>Some measurements are outside their target but with low confidence, usually because of the camera angle or hidden joints. Check the measurements below, and film diagonally with your whole body visible to confirm.</p></div>'
      : '<div class="card ok"><h4>Nothing major flagged</h4><p>Everything measured is inside the target range. Try a faster tempo or film from another angle to look for subtler issues.</p></div>';

  const ms = r.metrics || [];
  const used = new Set();
  let html = '';
  for (const g of GROUPS) {
    const list = ms.filter((m) => (g.ids.includes(m.id) || (g.title === 'Technique' && !GROUPS.some((x) => x.ids.includes(m.id)))) && !used.has(m.id));
    const rank = (m) => (g.ids.includes(m.id) ? g.ids.indexOf(m.id) : 99);
    list.sort((p, q) => rank(p) - rank(q));
    list.forEach((m) => used.add(m.id));
    if (list.length) html += `<h3>${esc(g.title)}</h3><div class="metrics">${list.map(metricCard).join('')}</div>`;
  }
  $('metricGroups').innerHTML = html;
}

// ---------- strokes: key-frame snapshots, phases, kinetic chain ----------
const SNAP_LIMIT = 30;
async function seekTo(v, t) {
  if (Math.abs(v.currentTime - t) < 0.001 && v.readyState >= 2 && !v.seeking) return true;
  v.currentTime = t;
  return once(v, 'seeked', 4000);
}
async function rawFrameAt(t) {
  const key = t.toFixed(3);
  if (snapCache.has(key)) return snapCache.get(key);
  if (!(await seekTo(video, t))) return null;
  if (video.seeking || video.readyState < 2) { await once(video, 'canplay', 2000); if (video.readyState < 2) return null; }
  const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(video.videoWidth * scale); c.height = Math.round(video.videoHeight * scale);
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  snapCache.set(key, c);
  return c;
}
// Box around the player over a stroke (normalized image coords), so snapshots zoom in on them.
function playerBox(times, aspect) {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const t of times) {
    const f = frameAt(frames, t); if (!f || !f.lm) continue;
    for (const p of f.lm) { if ((p.visibility ?? 1) < 0.3) continue; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  }
  if (x1 <= x0 || y1 <= y0) return { x0: 0, y0: 0, x1: 1, y1: 1 };
  let w = x1 - x0, h = y1 - y0;
  x0 -= w * 0.18; x1 += w * 0.18; y0 -= h * 0.12; y1 += h * 0.1;
  // keep a portrait-ish 3:4 shape in pixel space (aspect = video w/h)
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let pw = (x1 - x0) * aspect, ph = y1 - y0;
  if (pw / ph < 0.75) pw = ph * 0.75; else ph = pw / 0.75;
  w = Math.min(1, pw / aspect); h = Math.min(1, ph);
  const nx0 = Math.max(0, Math.min(1 - w, cx - w / 2)), ny0 = Math.max(0, Math.min(1 - h, cy - h / 2));
  return { x0: nx0, y0: ny0, x1: nx0 + w, y1: ny0 + h };
}
function annotate(raw, t, angles, box) {
  box = box || { x0: 0, y0: 0, x1: 1, y1: 1 };
  const sx = box.x0 * raw.width, sy = box.y0 * raw.height, sw = (box.x1 - box.x0) * raw.width, sh = (box.y1 - box.y0) * raw.height;
  const k = Math.min(2, 480 / Math.max(sw, sh));
  const c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.drawImage(raw, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const f = frameAt(frames, t);
  if (f && f.lm) {
    const lm = f.lm.map((p) => ({ ...p, x: (p.x - box.x0) / (box.x1 - box.x0), y: (p.y - box.y0) / (box.y1 - box.y0) }));
    drawSkeleton(g, lm, c.width, c.height, state.hand);
    const tag = (idx, text, color) => {
      const p = lm[idx]; if (!p || text == null || (p.visibility ?? 1) < 0.3) return;
      g.font = '700 ' + Math.max(12, c.width / 22) + 'px system-ui';
      const w = g.measureText(text).width + 10;
      const x = Math.max(2, Math.min(c.width - w - 2, p.x * c.width + 10)), y = Math.max(16, Math.min(c.height - 6, p.y * c.height - 8));
      g.fillStyle = 'rgba(0,0,0,.7)'; g.fillRect(x - 5, y - 15, w, 21);
      g.fillStyle = color; g.fillText(text, x, y);
    };
    const playEl = state.hand === 'left' ? 13 : 14, playKnee = state.hand === 'left' ? 25 : 26;
    if (angles) {
      if (Number.isFinite(angles.elbow)) tag(playEl, Math.round(angles.elbow) + '°', '#ffb347');
      if (Number.isFinite(angles.knee)) tag(playKnee, Math.round(angles.knee) + '°', '#7db7ff');
    }
  }
  return c.toDataURL('image/jpeg', 0.85);
}
async function captureSnapshots(r) {
  if (!video.videoWidth) return; // no clip loaded (e.g. injected frames)
  const items = r.items.slice(0, SNAP_LIMIT);
  await locked(async () => {
    const wasT = video.currentTime;
    video.pause(); video.controls = false;
    try {
      for (let i = 0; i < items.length; i++) {
        if (cancelReq || result !== r) return;
        const it = items[i];
        setStatus('Preparing key frames for ' + (state.mode === 'serve' ? 'serve' : 'stroke') + ' ' + (i + 1) + ' of ' + items.length + '…', i / items.length);
        const snaps = {};
        const kts = ['backswing', 'contact', 'finish'].map((k) => it.keyframes?.[k]).filter(Number.isFinite);
        const box = playerBox(kts, video.videoWidth / video.videoHeight);
        for (const k of ['backswing', 'contact', 'finish']) {
          const t = it.keyframes?.[k];
          if (!Number.isFinite(t)) continue;
          const raw = await rawFrameAt(t);
          snaps[k] = raw ? annotate(raw, t, it.angles?.[k], box) : null;
        }
        it._snaps = snaps;
        renderStrokes(r);
      }
    } finally { await seekTo(video, wasT); video.controls = true; }
  });
  if (result === r) setStatus('Done. Press play to review, open the Strokes tab for key frames, or click the timeline.');
}
function phaseBar(p) {
  if (!p) return '';
  const segs = [
    ['ph-back', 'Backswing', p.backswingStart, p.forwardStart],
    ['ph-fwd', 'Forward', p.forwardStart, p.contact],
    ['ph-fol', 'Follow-through', p.contact, p.finish],
    ['ph-rec', 'Recovery', p.finish, p.recovered],
  ].filter((s) => Number.isFinite(s[2]) && Number.isFinite(s[3]) && s[3] > s[2]);
  if (!segs.length) return '';
  const total = segs.reduce((a, s) => a + (s[3] - s[2]), 0);
  return `<div class="phasebar">${segs.map((s) => `<div class="${s[0]}" style="width:${((s[3] - s[2]) / total) * 100}%" title="${s[1]}: ${Math.round((s[3] - s[2]) * 1000)} ms">${Math.round((s[3] - s[2]) * 1000)} ms</div>`).join('')}</div>
    <div class="legend">${segs.map((s) => `<span><i class="${s[0]}"></i>${s[1]}</span>`).join('')}</div>`;
}
function chainView(ch, contact) {
  if (!ch) return '';
  const pts = [['Hips', ch.hip, '#7db7ff'], ['Shoulders', ch.shoulder, '#b38cff'], ['Elbow', ch.elbow, '#ffb347'], ['Wrist', ch.wrist, '#ff6a3d']].filter((p) => Number.isFinite(p[1]));
  if (pts.length < 2) return '';
  const ts = pts.map((p) => p[1]), lo = Math.min(...ts) - 0.03, hi = Math.max(...ts) + 0.03;
  const X = (t) => 8 + ((t - lo) / (hi - lo || 1)) * 284;
  const verdict = { 'proximal-to-distal': ['good', 'Good chain: hips → shoulders → arm'], simultaneous: ['warn', 'Segments peak together: let the hips lead'], 'arm-first': ['bad', 'Arm leads the body: start with legs and hips'] }[ch.order] || ['na', ch.order || ''];
  const rel = (t) => (Number.isFinite(contact) ? ` (${Math.round((t - contact) * 1000)} ms)` : '');
  return `<div class="chain"><div class="verdict"><span class="dot ${verdict[0]}"></span>${esc(verdict[1])}${ch.lagsMs && Number.isFinite(ch.lagsMs.hipToShoulder) ? ` · hips→shoulders ${Math.round(ch.lagsMs.hipToShoulder)} ms` : ''}${ch.lagsMs && Number.isFinite(ch.lagsMs.shoulderToWrist) ? ` · shoulders→wrist ${Math.round(ch.lagsMs.shoulderToWrist)} ms` : ''}</div>
    <div class="track" role="img" aria-label="Order of peak speeds">${pts.map((p, i) => `<span class="pk ${i % 2 ? 'lo' : 'hi'}" style="left:${(X(p[1]) / 300) * 100}%;--c:${p[2]}"><i></i><em>${p[0]}${rel(p[1])}</em></span>`).join('')}</div></div>`;
}
function renderStrokes(r) {
  const items = r.ok ? r.items || [] : [];
  $('tabStrokes').hidden = !items.length;
  if (!items.length) { $('strokeList').innerHTML = ''; if (!$('tab-strokes').hidden) showTab('overview'); return; }
  const ids = Object.keys(r.defs || {}).filter((id) => items.some((it) => it.values && id in it.values));
  const kind = state.mode === 'serve' ? 'Serve' : 'Stroke';
  $('strokeList').innerHTML = items.map((it, k) => {
    const snaps = ['backswing', 'contact', 'finish'].map((key) => {
      const label = { backswing: state.mode === 'serve' ? 'Racket back' : 'Backswing', contact: 'Contact', finish: 'Finish' }[key];
      const a = it.angles?.[key];
      const info = a ? [Number.isFinite(a.elbow) ? `elbow ${Math.round(a.elbow)}°` : '', Number.isFinite(a.knee) ? `knee ${Math.round(a.knee)}°` : ''].filter(Boolean).join(' · ') : '';
      return `<figure class="snap">${it._snaps?.[key] ? `<img src="${it._snaps[key]}" alt="${label} of ${kind.toLowerCase()} ${it.num}">` : `<div class="ph">${!Number.isFinite(it.keyframes?.[key]) ? 'not found' : k >= SNAP_LIMIT ? 'first ' + SNAP_LIMIT + ' only' : it._snaps ? 'unavailable' : video.videoWidth ? 'loading…' : 'no video'}</div>`}<figcaption>${label}<span>${esc(info)}</span></figcaption></figure>`;
    }).join('');
    const vals = ids.map((id) => {
      const d = r.defs[id], v = it.values[id], st = it.statuses?.[id] || 'na';
      const txt = id === 'sequencing' && Number.isFinite(v) ? SEQ_LABEL[Math.round(v)] : d.unit === '°' ? fmt(v, d.digits) + '°' : fmt(v, d.digits) + (d.unit ? ' ' + d.unit : '');
      return `<span title="${esc(d.label)}"><span class="dot ${st}"></span>${esc(d.label)}: <b>${esc(txt)}</b></span>`;
    }).join('');
    return `<article class="stroke">
      <div class="head"><h4>${kind} ${it.num}</h4><span class="meta">at ${fmt(it.t, 1)} s</span>
        <span class="row"><button class="btn small" data-act="slow" data-k="${k}">▶ Slow-mo</button>${state.mode === 'forehand' && it.curves ? `<button class="btn small ghost" data-act="ref" data-k="${k}">Save as my best stroke</button>` : ''}</span></div>
      <div class="snaps">${snaps}</div>
      ${phaseBar(it.phases)}
      ${chainView(it.chain, it.phases?.contact ?? it.t)}
      <div class="vals">${vals}</div>
    </article>`;
  }).join('');
}
$('strokeList').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]'); if (!b || !result) return;
  const it = result.items[+b.dataset.k];
  if (b.dataset.act === 'slow') {
    const p = it.phases || {};
    const t0 = Math.max(0, (p.backswingStart ?? it.tStart ?? it.t) - 0.4), t1 = (p.recovered ?? p.finish ?? it.tEnd ?? it.t) + 0.4;
    video.currentTime = t0; video.playbackRate = 0.25; video.play();
    const check = () => { if (video.paused) { video.playbackRate = 1; return; } if (video.currentTime >= t1) { video.pause(); video.playbackRate = 1; return; } video.requestVideoFrameCallback(check); };
    video.requestVideoFrameCallback(check);
    stage.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else if (b.dataset.act === 'ref') {
    store.set('formcoach.ref.v1', { mode: 'forehand', date: Date.now(), label: `Your stroke ${it.num} (${new Date().toLocaleDateString()})`, items: [{ num: 1, curves: it.curves, values: it.values }] });
    b.textContent = 'Saved ✓';
  }
});

// ---------- compare ----------
function renderCompareControls() {
  const saved = store.get('formcoach.ref.v1', null);
  $('useSaved').hidden = !(saved && state.mode === 'forehand');
  if (saved) $('useSaved').textContent = 'Compare with ' + saved.label;
  if (!ref && !$('compareOut').innerHTML) $('compareOut').innerHTML = state.mode === 'stance' ? '<p class="hint">Comparison works for forehands and serves.</p>' : '';
}
$('useSaved').addEventListener('click', () => {
  const saved = store.get('formcoach.ref.v1', null); if (!saved) return;
  ref = { name: saved.label, mode: saved.mode || 'forehand', result: { ok: true, items: saved.items } };
  $('refStatus').textContent = 'Reference: ' + saved.label;
  renderComparison();
});
$('refFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || busy) return;
  const rv = $('refVideo');
  const mode = state.mode, hand = $('refHand').value, style = state.style;
  await locked(async () => {
    rv.hidden = false; Object.assign(rv.style, { maxWidth: '320px', width: '100%', marginTop: '12px', borderRadius: '10px' });
    $('refStatus').textContent = 'Loading reference clip…';
    try {
      if (!(await openInVideo(rv, f))) { $('refStatus').textContent = 'This reference clip can’t be played in this browser. Try an MP4 (H.264).'; return; }
      let rf = [];
      try { rf = await trackVideo(rv, { draw: false, label: 'Tracking the reference player' }); }
      catch (err) { $('refStatus').textContent = 'Tracking the reference failed: ' + err.message; return; }
      if (cancelReq) { $('refStatus').textContent = 'Cancelled.'; return; }
      const rr = A.analyze(rf, { mode, hand, style, aspect: rv.videoWidth / rv.videoHeight || 16 / 9 });
      if (!rr.ok || !rr.items?.length) { $('refStatus').textContent = 'No usable strokes found in the reference clip' + (rr.reason ? ': ' + rr.reason : '.'); return; }
      ref = { name: f.name, mode, result: rr };
      $('refStatus').textContent = 'Reference: ' + f.name + ' · ' + rr.items.length + ' ' + (mode === 'serve' ? 'serves' : 'strokes') + ' found';
      setStatus('Reference tracked. See the comparison below.');
    } finally { rv.hidden = true; releaseVideo(rv); }
  });
  renderComparison();
});
function curveChart(c, t) {
  const all = [...c.user, ...c.ref].filter(Number.isFinite);
  if (!all.length) return '';
  let lo = Math.min(...all), hi = Math.max(...all); if (hi - lo < 1e-6) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
  const X = (i) => 6 + (t ? (t[i] + 1) / 2 : i / (c.user.length - 1)) * 288, Y = (v) => 8 + (1 - (v - lo) / (hi - lo)) * 96;
  const path = (arr) => { let d = '', pen = false; arr.forEach((v, i) => { if (!Number.isFinite(v)) { pen = false; return; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); pen = true; }); return d; };
  return `<svg viewBox="0 0 300 120" preserveAspectRatio="none" role="img" aria-label="${esc(c.label)}: you vs reference">
    <line x1="${X(Math.floor(c.user.length / 2))}" x2="${X(Math.floor(c.user.length / 2))}" y1="4" y2="108" stroke="#3a4350" stroke-dasharray="3 3"/>
    <path d="${path(c.ref)}" fill="none" stroke="#7db7ff" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <path d="${path(c.user)}" fill="none" stroke="#ff6a3d" stroke-width="2.4" vector-effect="non-scaling-stroke"/>
    </svg><div class="axis"><span>backswing</span><span>contact</span><span>follow-through</span></div>`;
}
function renderComparison() {
  if (!ref) return;
  if (!result?.ok) { $('compareOut').innerHTML = ''; return; }
  if (ref.mode && ref.mode !== state.mode) { $('compareOut').innerHTML = '<div class="panel" style="margin-top:14px"><p class="hint">The reference is a ' + esc(ref.mode) + ' clip. Switch to ' + esc(ref.mode) + ' or load a ' + esc(state.mode) + ' reference.</p></div>'; return; }
  if (typeof A.compareStrokes !== 'function') { $('compareOut').innerHTML = '<p class="err">Comparison isn’t available in this version.</p>'; return; }
  const cmp = A.compareStrokes(result.items || [], ref.result.items || [], { mode: state.mode });
  if (!cmp || !cmp.curves?.length) { $('compareOut').innerHTML = '<div class="panel"><p class="hint">Not enough matching stroke data to compare. Make sure both clips show the same stroke type.</p></div>'; return; }
  const sim = Math.round(cmp.similarity);
  $('compareOut').innerHTML = `<div class="panel" style="margin-top:14px">
      <div class="cmp-head"><div class="sim" style="color:${sim >= 80 ? 'var(--good)' : sim >= 60 ? 'var(--warn)' : 'var(--bad)'}">${sim}<small> / 100 similarity</small></div>
      <div class="keyl"><span><i style="background:#ff6a3d"></i>You (median stroke)</span><span><i style="background:#7db7ff"></i>Reference</span></div></div>
      ${cmp.summary?.length ? `<h3>Biggest differences</h3><ul>${cmp.summary.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
    </div>
    <div class="charts">${cmp.curves.map((c) => `<div class="chart"><div class="t"><b>${esc(c.label)}</b><span>avg diff ${fmt(c.meanDiff, c.unit === '°' ? 0 : 2)}${esc(c.unit === '°' ? '°' : ' ' + (c.unit || ''))}${c.worstPhase ? ' · worst in ' + esc(c.worstPhase) : ''}</span></div>${curveChart(c, cmp.t)}${c.tip ? `<div class="tip">${esc(c.tip)}</div>` : ''}</div>`).join('')}</div>`;
}

// ---------- history ----------
const HKEY = 'formcoach.history.v1';
function saveHistory(r) {
  const h = store.get(HKEY, []);
  const entry = { id: clipId + '|' + state.mode + '|' + state.hand + '|' + state.style, date: Date.now(), mode: state.mode, style: state.mode === 'forehand' ? state.style : null, score: r.score, count: r.items?.length || 0, view: r.view?.kind || null, metrics: Object.fromEntries((r.metrics || []).map((m) => [m.id, { v: Number.isFinite(m.value) ? +m.value.toFixed(3) : null, s: m.status, l: m.label, u: m.unit, d: m.digits }])) };
  const i = h.findIndex((x) => x.id === entry.id);
  if (i >= 0) h[i] = entry; else h.push(entry);
  store.set(HKEY, h.slice(-200));
}
function sparkline(points) {
  if (points.length < 2) return '';
  const xs = points.map((p) => p.date), ys = points.map((p) => p.score);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const X = (x) => 10 + ((x - x0) / (x1 - x0 || 1)) * 280, Y = (y) => 10 + (1 - y / 100) * 70;
  return `<svg class="spark" viewBox="0 0 300 90" preserveAspectRatio="none" role="img" aria-label="Score over time">
    <line x1="10" x2="290" y1="${Y(80)}" y2="${Y(80)}" stroke="#2a313b" stroke-dasharray="3 3"/>
    <polyline fill="none" stroke="#ff6a3d" stroke-width="2.5" vector-effect="non-scaling-stroke" points="${points.map((p) => X(p.date).toFixed(1) + ',' + Y(p.score).toFixed(1)).join(' ')}"/>
    ${points.map((p) => `<circle cx="${X(p.date)}" cy="${Y(p.score)}" r="3" fill="#ff6a3d"/>`).join('')}</svg>`;
}
function renderHistory() {
  const h = store.get(HKEY, []).filter((x) => x.mode === state.mode).sort((a, b) => a.date - b.date);
  if (!h.length) { $('historyOut').innerHTML = `<p class="hint">No saved ${state.mode} sessions yet.</p>`; return; }
  const keyIds = { forehand: ['elbow', 'shoulderTurn', 'sequencing', 'recovery'], stance: ['width', 'knee', 'lean'], serve: ['toss', 'timing', 'still'] }[state.mode];
  const head = keyIds.map((id) => esc(h.find((x) => x.metrics[id])?.metrics[id].l || id));
  const okS = (s) => (['good', 'warn', 'bad', 'na'].includes(s) ? s : 'na');
  const cell = (m, id) => { if (!m) return '–'; const v = id === 'sequencing' && m.v != null ? SEQ_LABEL[Math.round(m.v)] : (m.v == null ? '–' : fmt(m.v, m.d ?? 0) + (m.u === '°' ? '°' : '')); return `<span class="dot ${okS(m.s)}"></span>${esc(v)}`; };
  $('historyOut').innerHTML = `${sparkline(h)}
    <div class="scroll" style="overflow-x:auto"><table class="hist"><thead><tr><th>Date</th><th>Score</th><th>${state.mode === 'serve' ? 'Serves' : 'Strokes'}</th>${head.map((x) => `<th>${x}</th>`).join('')}</tr></thead>
    <tbody>${h.slice().reverse().map((x) => `<tr><td>${new Date(x.date).toLocaleDateString()} ${new Date(x.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td><td><b>${Number.isFinite(+x.score) && x.score !== null ? Math.round(+x.score) : '–'}</b></td><td>${Math.round(+x.count) || 0}</td>${keyIds.map((id) => `<td>${cell(x.metrics[id], id)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
$('clearHistory').addEventListener('click', () => { store.set(HKEY, []); renderHistory(); });

// ---------- timeline ----------
const tl = $('timeline'), tctx = tl.getContext('2d');
function drawTimeline() {
  if (!result || !result.series || tl.hidden) return;
  const dpr = window.devicePixelRatio || 1, Wc = tl.clientWidth, Hc = tl.clientHeight;
  if (!Wc) return;
  if (tl.width !== Math.round(Wc * dpr)) { tl.width = Math.round(Wc * dpr); tl.height = Math.round(Hc * dpr); }
  tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  tctx.clearRect(0, 0, Wc, Hc);
  const { t, y, label, unit, thr, band } = result.series;
  if (!t?.length) return;
  const padL = 40, padR = 12, padT = 30, padB = 20;
  const t1 = Math.max(Number.isFinite(video.duration) ? video.duration : 0, t[t.length - 1] || 1);
  const finite = y.filter(Number.isFinite);
  let lo = Math.min(...finite, thr ?? Infinity, band ? band[0] : Infinity), hi = Math.max(...finite, thr ?? -Infinity, band ? band[1] : -Infinity);
  if (/speed/i.test(label)) lo = Math.min(0, lo);
  const X = (v) => padL + (v / (t1 || 1)) * (Wc - padL - padR);
  const Y = (v) => padT + (1 - (v - lo) / (hi - lo || 1)) * (Hc - padT - padB);
  tctx.font = '11px system-ui'; tctx.fillStyle = '#95a0ae';
  tctx.fillText(`${label} (${unit})`, padL, 12);
  tctx.fillText(fmt(hi, 1), 4, Y(hi) + 4); tctx.fillText(fmt(lo, 1), 4, Y(lo) + 4);
  if (band) { tctx.fillStyle = 'rgba(62,207,142,.10)'; tctx.fillRect(padL, Y(band[1]), Wc - padL - padR, Y(band[0]) - Y(band[1])); }
  if (thr != null) {
    tctx.strokeStyle = 'rgba(245,184,61,.6)'; tctx.setLineDash([4, 4]); tctx.beginPath(); tctx.moveTo(padL, Y(thr)); tctx.lineTo(Wc - padR, Y(thr)); tctx.stroke(); tctx.setLineDash([]);
    tctx.fillStyle = 'rgba(245,184,61,.9)'; tctx.fillText(state.mode === 'serve' ? 'toss threshold' : 'swing threshold', padL + 6, Y(thr) - 4);
  }
  tctx.strokeStyle = '#4da3ff'; tctx.lineWidth = 1.5; tctx.beginPath();
  let pen = false;
  t.forEach((tv, i) => { if (!Number.isFinite(y[i])) { pen = false; return; } pen ? tctx.lineTo(X(tv), Y(y[i])) : tctx.moveTo(X(tv), Y(y[i])); pen = true; });
  tctx.stroke();
  for (const m of result.markers || []) {
    const c = m.kind === 'hit' ? '#ff6a3d' : m.kind === 'toss' ? '#4da3ff' : m.kind === 'move' ? '#3ecf8e' : '#95a0ae';
    tctx.strokeStyle = c; tctx.fillStyle = c; tctx.lineWidth = 1; tctx.beginPath(); tctx.moveTo(X(m.t), padT); tctx.lineTo(X(m.t), Hc - padB); tctx.stroke();
    if (m.kind !== 'move') tctx.fillText(m.label, X(m.t) + 4, padT - 6);
  }
  const ph = X(video.currentTime || 0);
  tctx.strokeStyle = '#fff'; tctx.lineWidth = 2; tctx.beginPath(); tctx.moveTo(ph, padT - 4); tctx.lineTo(ph, Hc - padB + 4); tctx.stroke();
  tctx.fillStyle = '#95a0ae'; tctx.fillText('0 s', padL + 6, Hc - 5); tctx.fillText(fmt(t1, 1) + ' s', Wc - padR - 34, Hc - 5);
  tl._map = { padL, padR, t1, Wc };
}
tl.addEventListener('click', (e) => {
  if (!tl._map || busy) return;
  const { padL, padR, t1, Wc } = tl._map, r = tl.getBoundingClientRect();
  video.pause(); video.currentTime = Math.max(0, Math.min(t1, ((e.clientX - r.left - padL) / (Wc - padL - padR)) * t1));
});

// test hook for automated QA: inject pre-tracked frames
window.__tt = {
  async load(fr, opts = {}) { frames = fr; Object.assign(state, opts); await runAnalysis(); },
  setRef(fr, hand = 'right', name = 'reference') { const rr = A.analyze(fr, { mode: state.mode, hand, style: state.style }); ref = { name, mode: state.mode, result: rr }; renderComparison(); return rr.ok; },
  showTab, state, get result() { return result; },
  // dev: track a list of clips (served by node server.js --dev) and save their frames to testdata/frames/
  async batch(names, opts = {}) {
    const log = (window.__batchLog = []);
    for (const n of names) {
      try {
        const b = await (await fetch('testdata/clips/' + n)).blob();
        if (!(await openInVideo(video, b))) { log.push(n + ': unplayable'); continue; }
        showVideo(true);
        let fr = [];
        await locked(async () => { fr = await trackVideo(video, { draw: true, label: 'Batch ' + n }); });
        const body = JSON.stringify({ clip: n, aspect: video.videoWidth / video.videoHeight, width: video.videoWidth, height: video.videoHeight, duration: video.duration, frames: fr });
        const r = await fetch('/api/dev/frames?name=' + encodeURIComponent(n.replace(/\.[^.]+$/, '')), { method: 'POST', body });
        log.push(n + ': ' + fr.length + ' frames, ' + fr.filter((f) => f.lm).length + ' poses, save ' + r.status);
      } catch (e) { log.push(n + ': ERROR ' + e.message); }
    }
    log.push('DONE');
    return log;
  },
};
