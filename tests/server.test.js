const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const ffmpeg = require('ffmpeg-static');
const { start } = require('../server');

let server, base;
before(async () => {
  server = start(0);
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => new Promise(resolve => server.close(resolve)));

test('health and static app', async () => {
  const health = await fetch(base + '/api/health');
  assert.deepEqual(await health.json(), { ok: true, ffmpeg: true });
  for (const [path, type] of [['/', 'text/html'], ['/analysis.js?v=1', 'text/javascript']]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type').startsWith(type));
    await res.arrayBuffer();
  }
});

test('rejects traversal and private paths before filesystem lookup', async () => {
  for (const path of ['/../package.json', '/%2e%2e%2fpackage.json', '/..%5cpackage.json',
    '/.git/config', '/NODE_MODULES/ffmpeg-static/package.json']) {
    // Send the raw path so URL normalization cannot remove the traversal.
    const req = http.get(base, { path });
    const [res] = await once(req, 'response');
    res.resume();
    assert.equal(res.statusCode, 403, path);
  }
});

function convert(body) {
  return fetch(base + '/api/convert', { method: 'POST', body });
}

test('rejects garbage with a diagnostic', async () => {
  const res = await convert('garbage');
  assert.equal(res.status, 422);
  assert.match((await res.json()).error, /invalid|error/i);
});

test('rotates and converts a 60 fps MOV to portrait H.264', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'coach-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args],
    { cwd: dir, encoding: 'utf8', windowsHide: true });
  const hevc = /\blibx265\b/.test(run('-encoders'));
  if (!hevc) t.diagnostic('libx265 unavailable, using MPEG-4 Part 2');
  run('-f', 'lavfi', '-i', 'testsrc=size=1920x1080:rate=60:duration=2', '-pix_fmt', 'yuv420p',
    ...(hevc ? ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-tag:v', 'hvc1']
      : ['-c:v', 'mpeg4']), 'source.mov');
  run('-display_rotation:v:0', '90', '-i', 'source.mov', '-c', 'copy', 'phone.mov');
  const body = readFileSync(join(dir, 'phone.mov'));
  const startTime = performance.now();
  const res = await convert(body);
  if (res.status !== 200) assert.fail(await res.text());
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  const bytes = Buffer.from(await res.arrayBuffer());
  t.diagnostic((hevc ? 'HEVC' : 'MPEG-4') + ' conversion including transfer took ' +
    ((performance.now() - startTime) / 1000).toFixed(2) + ' s');
  const output = join(dir, 'result.mp4');
  writeFileSync(output, bytes);
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', output], { encoding: 'utf8', windowsHide: true });
  assert.match(probe.stderr, /Video: h264.*yuv420p.*720x1280.*60 fps/);
  assert.doesNotMatch(probe.stderr, /Audio:|rotation of (?:-)?90/);
});
