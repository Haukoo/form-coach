'use strict';

// Metres, seconds and joint angles in degrees. Front view, facing -z.
// Build right-handed poses, then reflect and exchange anatomical pairs.
const rad = Math.PI / 180;
const point = (x, y, z) => ({ x, y, z });
const add = (a, x, y, z) => point(a.x + x, a.y + y, a.z + z);
const ease = x => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, x)))) / 2;
const reach = angle => 2 * .31 * Math.sin(angle * rad / 2);

// Equal-length arm segments. Choose the elbow below the shoulder-wrist line.
function arm(w, side, wrist) {
  const a = w[11 + side];
  const x = wrist.x - a.x, y = wrist.y - a.y, z = wrist.z - a.z;
  const d = Math.hypot(x, y, z), h = Math.hypot(x, z);
  if (!Number.isFinite(d) || d > .620001) throw new RangeError('Wrist outside reach');
  const r = Math.sqrt(Math.max(0, .31 ** 2 - (d / 2) ** 2));
  const k = .5 - r * y / (d * h);
  w[13 + side] = add(a, k * x, y / 2 + r * h / d, k * z);
  w[15 + side] = wrist;
  for (const j of [17, 19, 21]) w[j + side] = add(wrist, (j - 19) * .012, 0, -.07);
}

function body({ knee = 140, width = 1.7, lean = 20 }, shoulders, hips, steps) {
  const w = [];
  const chest = point(0, -.52 * Math.cos(lean * rad), -.52 * Math.sin(lean * rad));
  for (let j = 0; j < 11; j++) w[j] = add(chest, .07 * Math.sin(j), -.21 + .035 * Math.cos(j), -.09);
  for (const i of [0, 1]) {
    const sign = i ? -1 : 1;
    const axis = (radius, yaw) => [sign * radius * Math.cos(yaw * rad), 0, sign * radius * Math.sin(yaw * rad)];
    const sh = w[11 + i] = add(chest, ...axis(.2, shoulders));
    const hip = w[23 + i] = point(...axis(.15, hips));
    const [offset, lift] = steps[i];
    const x = sign * .2 * width + offset;
    const span = .86 * Math.sin(knee * rad / 2);
    const y = Math.sqrt(span ** 2 - (x - hip.x) ** 2) - lift;
    const ankle = w[27 + i] = point(x, y, hip.z);
    const bend = Math.sqrt(Math.max(0, .43 ** 2 - ((x - hip.x) ** 2 + y * y) / 4));
    w[25 + i] = point((hip.x + x) / 2, y / 2, hip.z - bend);
    w[29 + i] = add(ankle, 0, .04, .05);
    w[31 + i] = add(ankle, 0, .07, -.16);
    arm(w, i, add(sh, 0, .22, -.36));
  }
  return w;
}

function sequence({ fps = 30, seed = 42, noise = .001, aspect = 16 / 9, hand }, duration, pose) {
  const jitter = () => noise * (2 * ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) - 1);
  return Array.from({ length: Math.round(duration * fps) }, (_, i) => {
    const t = i / fps;
    const { joints, shift = 0 } = pose(t);
    const w = joints.map((_, j) => {
      const left = hand === 'left';
      const p = joints[left && j >= 11 ? (j % 2 ? j + 1 : j - 1) : j];
      return point((left ? -p.x : p.x) + jitter(), p.y + jitter(), p.z + jitter());
    });
    const lm = w.map(p => ({ x: .5 + (p.x + shift) / (2.2 * aspect), y: .47 + p.y / 2.2,
      z: p.z / (2.2 * aspect), visibility: .99 }));
    return { t, w, lm };
  });
}

const planted = [[0, 0], [0, 0]];
function forehands(options = {}) {
  const { count = 4, elbow = 115, shoulderTurn = 65, hipTurn = 32,
    rise = .51, finish = .14 } = options; // finish relative to shoulder
  return sequence(options, count * 1.5, t => {
    const phase = t % 1.5;
    const swing = start => ease((phase - start) / .36) - ease((phase - .83) / .65);
    const u = swing(.4);
    const joints = body(options, shoulderTurn * (swing(.38) - .5), hipTurn * (swing(.34) - .5), planted);
    const y = rise * (1 - u) - finish;
    // Extend the arm during a low backswing if the contact bend cannot reach it.
    const radius = Math.sqrt(Math.max(.08 ** 2, reach(elbow) ** 2 - y * y));
    const azimuth = (12 + 124 * u) * rad;
    arm(joints, 1, add(joints[12], -radius * Math.cos(azimuth), y, -radius * Math.sin(azimuth)));
    return { joints };
  });
}

function stance(options = {}) {
  const { shuffle = true } = options;
  return sequence(options, 4, t => {
    // Lead foot steps first. World landmarks stay hip-centred during translation.
    const dir = t < 2 ? 1 : -1;
    const u = shuffle ? (t % 2 - .6) / .7 : -1;
    const shift = shuffle ? (dir < 0 ? .38 : 0) + dir * .38 * ease(u) : 0;
    const steps = [0, 1].map(i => {
      const progress = ease((u - (i === (dir > 0 ? 0 : 1) ? 0 : .23)) / .77);
      return [dir * .38 * (progress - ease(u)), .025 * Math.sin(Math.PI * progress)];
    });
    return { joints: body(options, 0, 0, steps), shift };
  });
}

// Integral of a linear velocity ramp. Release at centre of peak-speed interval.
const ramp = (t, length) => t <= 0 ? 0 : t < length ? t * t / (2 * length) : t - length / 2;
function serves(options = {}) {
  const { count = 3, velocity = 2.55, pause = .65, strike = .16, freeArmUp = false } = options;
  const period = 2 + pause;
  return sequence(options, count * period, t => {
    const joints = body(options, 0, 0, planted);
    const u = t % period - .45 - pause;
    const lift = velocity * (ramp(u + .14, .09) - ramp(u - .05, .09));
    const drop = ease((u - .14) / .27);
    const reset = ease((u - .75) / .65);
    const drift = .17 * (1 - ease((u + pause + .45) / .31) + reset);
    const height = lift - (freeArmUp ? 0 : .19 * velocity * drop)
      + (freeArmUp ? .19 * drop - (.19 + .19 * velocity) * reset : 0);
    arm(joints, 0, point(.12 + drift, -.03 - height, -.48));
    const contact = velocity / 9.81 + strike;
    const hit = ease((u - contact + .11) / .22) - ease((u - contact - .2) / .58);
    arm(joints, 1, add(joints[12], -.22 + .53 * hit, .21 - .1 * hit, -.22 - .21 * hit));
    return { joints };
  });
}

module.exports = { forehands, stance, serves };
