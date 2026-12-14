'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, TIPS } = require('../analysis');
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
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' outside tolerance of ' + expected);
}

const flaws = [
  ['forehand', { elbow: 173 }, 'elbow', 'elbowStraight'],
  ['forehand', { knee: 175 }, 'knee', 'kneesUpright'],
  ['forehand', { shoulderTurn: 0, hipTurn: 0 }, 'shoulderTurn', 'shoulderTurn'],
  ['forehand', { shoulderTurn: 0, hipTurn: 0 }, 'hipTurn', 'hipTurn'],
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
