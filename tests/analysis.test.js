'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, prepare, compareStrokes, TIPS } = require('../analysis');
const { forehands, stance, serves } = require('./synth');

const generators = { forehand: forehands, stance, serve: serves };

function checkNumbers(value) {
  if (typeof value === 'number') assert.ok(!Number.isNaN(value), 'unexpected NaN');
  else if (value && typeof value === 'object') Object.values(value).forEach(checkNumbers);
}

function run(mode, options) {
  const result = analyze(generators[mode](options), { mode, ...options });
  assert.ok(result.ok, result.reason);
  checkNumbers(result);
  const expected = { forehand: 4, serve: 3, stance: 0 }[mode];
  assert.equal(result.items.length, expected, result.countLabel);
  assert.equal(result.markers.filter(m => m.kind === 'hit').length, expected);
  return result;
}

function metric(result, id) {
  const m = result.metrics.find(m => m.id === id);
  assert.ok(m, 'missing ' + id);
  assert.ok(Number.isFinite(m.value));
  return m;
}

function near(actual, expected, tolerance) {
  assert.ok(Number.isFinite(actual) && Number.isFinite(expected));
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' outside tolerance of ' + expected);
}

const flaws = [
  ['forehand', { elbow: 173 }, 'elbow', 'elbowStraight'],
  ['forehand', { knee: 175 }, 'knee', 'kneesUpright'],
  ['forehand', { shoulderTurn: 0, hipTurn: 0, viewAngle: 45 }, 'shoulderTurn', 'shoulderTurn'],
  ['forehand', { shoulderTurn: 0, hipTurn: 0, viewAngle: 45 }, 'hipTurn', 'hipTurn'],
  ['forehand', { rise: .08 }, 'lowHigh', 'flatPath'],
  ['forehand', { finish: -.1, rise: .35 }, 'finish', 'shortFinish'],
  ['stance', { width: .9 }, 'width', 'narrowStance'],
  ['stance', { lean: 1 }, 'lean', 'upright'],
  ['serve', { velocity: Math.sqrt(2 * 9.81 * .1) }, 'toss', 'lowToss'],
  ['serve', { strike: -.14 }, 'timing', 'hitRising'],
  ['serve', { freeArmUp: true }, 'freeArm', 'freeArmUp'],
  ['serve', { pause: 0 }, 'still', 'notStill'],
];

for (const fps of [30, 60]) {
  for (const hand of ['right', 'left']) {
    for (const mode of Object.keys(generators)) {
      test([fps, hand, mode].join(' '), () => {
        const r = run(mode, { fps, hand });
        assert.ok(r.metrics.filter(m => m.status === 'good').length >= .8 * r.metrics.length);
        if (mode === 'forehand') {
          r.items.forEach((hit, i) => near(hit.t, .58 + i * 1.5, .05));
          near(metric(r, 'elbow').value, 115, 4);
          assert.equal(metric(r, 'consistency').status, 'good');
        } else if (mode === 'serve') {
          assert.equal(r.markers.filter(m => m.kind === 'toss').length, 3);
          near(metric(r, 'toss').value, 100 * 2.55 ** 2 / (2 * 9.81), 5);
          near(metric(r, 'timing').value, .16, .05);
          near(metric(r, 'still').value, .65, .08);
        } else {
          assert.equal(r.markers.filter(m => m.kind === 'move').length, 2);
          assert.equal(metric(r, 'moveKnee').status, 'good');
          near(metric(r, 'width').value, 1.7, .02);
          near(metric(r, 'lean').value, 20, 1);
        }
      });
    }
  }

  for (const [mode, options, id, tip] of flaws) {
    test([fps, mode, tip].join(' '), () => {
      const r = run(mode, { fps, hand: fps === 60 ? 'left' : 'right', ...options });
      const m = metric(r, id);
      assert.equal(m.status, 'bad', id + ' measured ' + m.value);
      assert.equal(m.tip, TIPS[tip]);
      assert.ok(r.focus.some(f => f.metric === m.label && f.issue === TIPS[tip].issue && f.status === 'bad'));
      if (id === 'toss') near(m.value, 10, 2);
    });
  }
}

test('drive grades a smaller rise as good', () => {
  const r = run('forehand', { style: 'drive', rise: .24, finish: .01 });
  assert.equal(metric(r, 'lowHigh').status, 'good');
});

test('stationary stance has no movement assessment', () => {
  const r = run('stance', { shuffle: false });
  assert.deepEqual(r.markers, []);
  assert.ok(!r.metrics.some(m => m.id === 'moveKnee'));
});

test('empty, short and missing poses return an explanation', () => {
  for (const clip of [[], stance().slice(0, 9), Array(20).fill(null), Array(20).fill({ lm: null, w: null })]) {
    const r = analyze(clip);
    assert.equal(r.ok, false);
    assert.match(r.reason, /not enough frames/i);
    checkNumbers(r);
  }
});

test('intermittent missing poses retain useful samples and warn', () => {
  const frames = stance().map((f, i) => i % 3 ? f : { t: f.t, lm: null, w: null });
  const r = analyze(frames, { mode: 'stance' });
  assert.ok(r.ok);
  near(r.quality.detected, 2 / 3, .001);
  assert.ok(r.quality.warnings.length);
  checkNumbers(r);
});

test('repeated timestamps do not inflate fps or alter hits', () => {
  const frames = forehands();
  const r = analyze(frames.flatMap((f, i) => i % 5 ? [f] : [f, f, f]));
  assert.ok(r.ok);
  near(r.quality.fps, 30, .01);
  assert.deepEqual(r.items, analyze(frames).items);
  checkNumbers(r);
});

test('no elapsed time cannot yield a meaningful frame rate', () => {
  const r = analyze(stance().map(f => ({ ...f, t: 0 })), { mode: 'stance' });
  assert.equal(r.ok, false);
  assert.ok(r.reason);
  checkNumbers(r);
});

test('a 150 ms gap is bridged, longer and unbounded gaps stay masked', () => {
  const dropouts = [
    { joints: [16], start: .5, end: .65 },
    { joints: [15], start: .5, end: .67 },
    { joints: [25], end: .05 }, { joints: [26], start: 3.95 },
  ];
  const p = prepare(stance({ fps: 60, dropouts, noise: 0, shuffle: false }));
  near(p.visibility[32][16], .1, .001);
  near(p.W[32][16].y, p.W[15][16].y, .0001);
  near(p.P[32][16].x, p.P[15][16].x, .0001);
  assert.equal(p.W[32][15], null);
  assert.equal(p.P[32][15], null);
  assert.equal(p.W[0][25], null);
  assert.equal(p.W.at(-1)[26], null);
  checkNumbers(p);
});

test('smoothing retains the peak of a short swing and does not shift contact', () => {
  const frames = forehands({ fps: 60, noise: 0 });
  const hit = analyze(frames).items[0];
  const rawSpeed = frames.slice(1, 60).map((_, i) => {
    const a = frames[i].w[16], b = frames[i + 2].w[16];
    return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * 30;
  });
  const peak = Math.max(...rawSpeed);
  near(hit.values.speed, peak, peak * .03);
  near(hit.t, (rawSpeed.indexOf(peak) + 1) / 60, 1 / 60);
});

test('masked wrists cannot create swings and missing knees stay visible as unavailable', () => {
  const hidden = analyze(forehands({ dropouts: [{ joints: [16] }] }));
  assert.equal(hidden.ok, false);
  checkNumbers(hidden);
  for (const mode of ['forehand', 'serve', 'stance']) {
    const r = run(mode, { dropouts: [{ joints: [25, 26, 27, 28] }] });
    const knee = r.metrics.find(m => m.id === 'knee');
    assert.equal(knee.confidence, 'low');
    assert.equal(knee.status, 'na');
    assert.equal(knee.value, null);
    assert.ok(!r.focus.some(f => f.metric === knee.label));
    for (const m of r.metrics) {
      assert.ok(['low', 'medium', 'high'].includes(m.confidence));
      assert.ok(m.confidenceReason.length);
    }
  }
});

test('a hidden leg reduces confidence even if the other leg can be measured', () => {
  const r = run('forehand', { knee: 175, dropouts: [{ joints: [25, 27] }] });
  const m = metric(r, 'knee');
  assert.equal(m.status, 'bad');
  assert.equal(m.confidence, 'low');
  assert.ok(!r.focus.some(f => f.metric === m.label));
  assert.equal(metric(r, 'elbow').confidence, 'high');
});

test('view uses aspect-corrected widths and suppresses unreliable rotation advice', () => {
  for (const [viewAngle, kind] of [[0, 'front'], [45, 'diagonal'], [90, 'side']]) {
    const r = run('forehand', { aspect: 9 / 16, viewAngle, shoulderTurn: 0, hipTurn: 0 });
    assert.equal(r.view.kind, kind);
    assert.ok(r.view.confidence > 0 && r.view.confidence <= 1 && r.view.note);
    for (const id of ['hipTurn', 'shoulderTurn']) {
      const m = metric(r, id);
      assert.equal(m.status, 'bad');
      assert.equal(m.confidence, kind === 'diagonal' ? 'high' : 'low');
      assert.equal(r.focus.some(f => f.metric === m.label), kind === 'diagonal');
    }
    assert.equal(run('forehand', { viewAngle, hand: 'left' }).view.kind, kind);
  }
});

test('the score weights graded metrics by confidence and excludes information', () => {
  const r = run('forehand', { elbow: 170, transfer: 0, knee: 175, dropouts: [{ joints: [25] }] });
  let sum = 0, total = 0;
  for (const m of r.metrics.filter(m => !m.info && m.status !== 'na')) {
    const w = { high: 1, medium: .7, low: .3 }[m.confidence];
    sum += w * { good: 100, warn: 50, bad: 0 }[m.status];
    total += w;
  }
  assert.equal(r.score, Math.round(sum / total));
});

test('kinetic chain separates hip-led, simultaneous and arm-first peaks', () => {
  const opts = { fps: 60, viewAngle: 45 };
  const good = run('forehand', { ...opts, extension: 30 });
  assert.equal(metric(good, 'sequencing').status, 'good');
  for (const { chain, t } of good.items) {
    assert.equal(chain.order, 'proximal-to-distal');
    assert.equal(chain.wrist, t);
    near(chain.elbow, t, .05);
    for (const lag of Object.values(chain.lagsMs)) assert.ok(lag >= 20 && lag <= 150);
  }
  const together = run('forehand', { ...opts, hipOffset: 0, shoulderOffset: 0 });
  assert.equal(together.items[0].chain.order, 'simultaneous');
  assert.equal(metric(together, 'sequencing').status, 'warn');
  const late = run('forehand', { ...opts, hipOffset: .035, shoulderOffset: .05, armOffset: -.08 });
  assert.equal(metric(late, 'sequencing').status, 'bad');
  assert.ok(late.items.every(i => i.chain.order === 'arm-first' && i.chain.lagsMs.shoulderToWrist < 0));
  assert.ok(late.focus.some(f => f.issue === TIPS.sequencing.issue));
});

test('local angular slopes resist joint noise and flag undersampled sequences', () => {
  for (const fps of [30, 120]) {
    const r = run('forehand', { fps, noise: .01, viewAngle: 45 });
    assert.equal(metric(r, 'sequencing').status, 'good');
  }
  const slow = run('forehand', { fps: 24, viewAngle: 45 });
  assert.equal(metric(slow, 'sequencing').confidence, 'low');
});

test('an occlusion at contact lowers elbow confidence despite clear surrounding frames', () => {
  const dropouts = Array.from({ length: 4 }, (_, i) => ({
    joints: [14], start: i * 1.5 + .53, end: i * 1.5 + .65,
  }));
  const r = run('forehand', { elbow: 173, dropouts });
  assert.equal(metric(r, 'elbow').confidence, 'low');
  assert.equal(metric(r, 'knee').confidence, 'high');
  assert.ok(!r.focus.some(f => f.issue === TIPS.elbowStraight.issue));
});

test('transfer is signed toward the non-playing foot and free hand uses the torso', () => {
  for (const hand of ['left', 'right']) {
    const r = run('forehand', { hand, transfer: -.1, freeArmLow: true });
    assert.ok(metric(r, 'weightTransfer').value < -.1);
    assert.equal(metric(r, 'weightTransfer').status, 'bad');
    assert.equal(metric(r, 'freeArm').status, 'warn');
    assert.equal(metric(run('forehand', { hand }), 'freeArm').status, 'good');
  }
});

test('phases, keyframes, annotations and curves agree with contact', () => {
  for (const mode of ['forehand', 'serve']) {
    const r = run(mode, { fps: 60, backswing: .3 });
    for (const { phases: p, keyframes, angles, t, curves, values } of r.items) {
      assert.ok(p.ready < p.forwardStart && p.forwardStart < t && t < p.finish && p.finish < p.recovered);
      assert.deepEqual(keyframes, { backswing: p.forwardStart, contact: t, finish: p.finish });
      assert.equal(t, p.contact);
      near(values.recovery, p.recovered - t, .001);
      near(p.backswingStart, p.ready, .05);
      near(values.tempo, (p.forwardStart - p.backswingStart) / (t - p.forwardStart), .001);
      if (mode === 'forehand') near(angles.contact.elbow, values.elbow, .001);
      assert.ok(Object.values(curves).every(c => c.length === 51));
      assert.deepEqual([curves.t[0], curves.t[25], curves.t[50]], [-1, 0, 1]);
      near(curves.elbow[25], angles.contact.elbow, .001);
      near(curves.shoulderYaw[25], angles.contact.shoulderTurnFromStart, .001);
      near(curves.hipYaw[50], angles.finish.hipTurnFromStart, .001);
    }
  }
});

test('recovery is graded only when the wrist actually returns', () => {
  for (const [recovery, status] of [[.25, 'good'], [.47, 'warn'], [.75, 'bad']]) {
    const r = run('forehand', { recovery });
    assert.equal(metric(r, 'recovery').status, status);
    if (status === 'bad') assert.ok(r.focus.some(f => f.issue === TIPS.recovery.issue));
  }
  const cut = analyze(forehands().filter(f => f.t < .9));
  assert.equal(cut.items[0].phases.recovered, null);
  assert.equal(cut.items[0].statuses.recovery, 'na');
  const tossOnly = analyze(serves().filter(f => f.t < 1.35), { mode: 'serve' });
  assert.equal(tossOnly.items[0].keyframes.contact, null);
  assert.equal(tossOnly.items[0].curves, null);
  checkNumbers([cut, tossOnly]);
});

test('comparison uses median strokes, normalizes handedness and identifies elbow change', () => {
  const ref = run('forehand', {}).items;
  assert.equal(compareStrokes(ref, ref).similarity, 100);
  const mirrored = run('forehand', { hand: 'left', seed: 931, fps: 60, viewAngle: 45 }).items;
  const match = compareStrokes(mirrored, ref);
  assert.ok(match.similarity > 90, match.similarity);
  assert.equal(match.curves.length, 6);
  const straight = run('forehand', { elbow: 155 }).items;
  const different = compareStrokes([...straight, ref[0]], ref);
  assert.ok(different.similarity < match.similarity - 15);
  assert.equal(different.curves[0].id, 'elbow');
  near(different.curves[0].meanDiff, 40, 2);
  assert.match(different.summary[0], /elbow.*straighter/);
  assert.ok(different.summary.length <= 3);
  assert.equal(compareStrokes([], ref).curves.length, 0);
  checkNumbers([match, different, compareStrokes([], [])]);
});
