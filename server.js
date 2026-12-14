const http = require('node:http');
const fs = require('node:fs');
const { mkdtemp, realpath, rm, stat } = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');

let ffmpeg;
try { ffmpeg = require('ffmpeg-static'); } catch { /* health reports missing dependency */ }
const available = () => Boolean(ffmpeg && fs.existsSync(ffmpeg));
const host = '127.0.0.1';
const devMode = process.argv.includes('--dev');
const root = fs.realpathSync(__dirname);
const limit = 4 * 1024 ** 3;
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.svg': 'image/svg+xml', '.png': 'image/png'
};

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function blocked(name) {
  return /[\\:\0]/.test(name) || name.split('/').some(part =>
    part.startsWith('.') || /[. ]$/.test(part) || /^node_modules$/i.test(part));
}

async function serve(req, res, name) {
  if (name === '/') name = '/index.html';
  if (!name.startsWith('/') || blocked(name)) return res.writeHead(403).end();
  const file = await realpath(path.join(root, name));
  const relative = path.relative(root, file);
  if (path.isAbsolute(relative) || blocked(relative.split(path.sep).join('/'))) {
    return res.writeHead(403).end();
  }
  const info = await stat(file);
  if (!info.isFile()) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': info.size
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(fs.createReadStream(file), res);
}

function transcode(input, output, signal) {
  // Round both dimensions down for 4:2:0, including odd-sized small inputs.
  const factor = 'min(1,720/min(iw,ih))';
  const scale = "scale='trunc(iw*" + factor + "/2)*2':'trunc(ih*" + factor + "/2)*2'";
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file',
      '-format_whitelist', 'mov,matroska,webm,avi,mpegts,mpeg,flv,h264,hevc',
      '-i', input, '-map', '0:v:0', '-vf', scale, '-fps_mode', 'passthrough',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart', '-an', output
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const stop = () => child.kill();
    signal.addEventListener('abort', stop, { once: true });
    let tail = '';
    child.stderr.setEncoding('utf8').on('data', data => { tail = (tail + data).slice(-4096); });
    child.on('error', err => { tail = err.message; });
    child.on('close', code => {
      signal.removeEventListener('abort', stop);
      if (code === 0) resolve();
      else reject(new Error(tail.trim().split(/\r?\n/).slice(-6).join('\n') || 'Conversion failed'));
    });
  });
}

async function convert(req, res) {
  if (!available()) return json(res, 422, { error: 'FFmpeg missing. Run npm rebuild ffmpeg-static.' });
  const tooLarge = () => {
    res.setHeader('Connection', 'close');
    json(res, 413, { error: 'Video exceeds 4 GB' });
  };
  if (Number(req.headers['content-length']) > limit) return tooLarge();
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const dir = await mkdtemp(path.join(os.tmpdir(), 'form-coach-'));
  const input = path.join(dir, 'upload');
  const output = path.join(dir, 'result.mp4');
  try {
    let bytes = 0;
    async function* chunks() {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > limit) return;
        yield chunk;
      }
    }
    await pipeline(chunks(), fs.createWriteStream(input));
    if (bytes > limit) return tooLarge();
    if (res.destroyed) return;
    await transcode(input, output, controller.signal);
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': (await stat(output)).size });
    await pipeline(fs.createReadStream(output), res);
  } catch (err) {
    if (!res.destroyed && !res.headersSent) json(res, 422, { error: err.message.replaceAll(dir, '') });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function handle(req, res) {
  const authority = host + ':' + req.socket.localPort;
  if (req.headers.host !== authority && req.headers.host !== 'localhost:' + req.socket.localPort) {
    return res.writeHead(403).end();
  }
  let name;
  try { name = decodeURIComponent(req.url.split('?')[0]); }
  catch { return res.writeHead(400).end(); }
  if (req.method === 'GET' && name === '/api/health') {
    return json(res, 200, { ok: true, ffmpeg: available() });
  }
  if (req.method === 'POST' && name === '/api/convert') {
    if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) {
      return res.writeHead(403).end();
    }
    return convert(req, res);
  }
  // Dev only (opt-in with --dev): save tracked pose frames for offline calibration into testdata/frames/
  if (devMode && req.method === 'POST' && name === '/api/dev/frames') {
    if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) return res.writeHead(403).end();
    const clip = new URL(req.url, 'http://x').searchParams.get('name') || '';
    if (!/^[\w.-]{1,120}$/.test(clip)) return json(res, 400, { error: 'bad name' });
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 200e6) return json(res, 413, { error: 'too big' }); chunks.push(c); }
    const outDir = path.join(root, 'testdata', 'frames');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, clip + '.json'), Buffer.concat(chunks));
    return json(res, 200, { ok: true, bytes: size });
  }
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
  return serve(req, res, name);
}

function start(port = 5179) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      const missing = ['ENOENT', 'ENOTDIR', 'EACCES'].includes(err.code);
      if (!missing && !res.destroyed) console.error(err);
      if (!res.headersSent) res.writeHead(missing ? 404 : 500).end();
      else res.destroy();
    });
  });
  server.requestTimeout = 0; // Large local uploads can take several minutes.
  server.on('error', err => {
    if (err.code === 'EADDRINUSE' && port && port < 65535) server.listen(++port, host);
    else throw err;
  });
  return server.listen(port, host);
}

module.exports = { start };
if (require.main === module) {
  const server = start();
  server.once('listening', () => {
    const url = 'http://' + host + ':' + server.address().port + '/';
    console.log('Form Coach running at ' + url);
    if (!process.argv.includes('--no-open')) {
      spawn('cmd.exe', ['/c', 'start', '', url], { windowsHide: true, stdio: 'ignore' })
        .on('error', () => console.warn('Open ' + url + ' in your browser.'));
    }
  });
}
