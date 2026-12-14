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

function sequence({ fps = 30, seed = 42, noise = .001, aspect = 16 / 9, hand,
  viewAngle = 0, dropouts = [] }, duration, pose) {
  const cos = Math.cos(viewAngle * rad), sin = Math.sin(viewAngle * rad);
  const jitter = () => noise * (2 * ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) - 1);
  return Array.from({ length: Math.round(duration * fps) }, (_, i) => {
    const t = i / fps;
    const { joints, shift = 0 } = pose(t);
    const w = joints.map((_, j) => {
      const left = hand === 'left';
      const p = joints[left && j >= 11 ? (j % 2 ? j + 1 : j - 1) : j];
      const x = left ? -p.x : p.x;
      return point(x * cos - p.z * sin + jitter(), p.y + jitter(), p.z * cos + x * sin + jitter());
    });
    const lm = w.map(p => ({ x: .5 + (p.x + (hand === 'left' ? -shift : shift) * cos) / (2.2 * aspect), y: .47 + p.y / 2.2,
      z: p.z / (2.2 * aspect), visibility: .99 }));
    for (const { joints, start = 0, end = Infinity, visibility = .1 } of dropouts) {
      if (t < start || t >= end) continue;
      for (const j of joints) {
        lm[j].visibility = visibility;
        if (visibility < .5) {
          // Deliberately corrupt locations so tests catch accidental use.
          w[j].y += 5;
          lm[j].x -= 3;
        }
      }
    }
    return { t, w, lm };
  });
}

const planted = [[0, 0], [0, 0]];
function forehands(options = {}) {
  const { count = 4, elbow = 115, shoulderTurn = 65, hipTurn = 32,
    rise = .51, finish = .14, hipOffset = -.1, shoulderOffset = -.05, armOffset = 0,
    recovery = .35, transfer = .09, backswing = .32, extension = 0, freeArmLow = false } = options;
  const period = Math.max(1.5, 1 + recovery);
  return sequence(options, count * period, t => {
    const phase = t % period;
    const reset = ease((phase - .82) / recovery);
    const swing = offset => ease((phase - .4 - offset) / .36) - reset;
    const u = swing(armOffset) + backswing * (1 - ease((phase - .06) / .28) + reset);
    // Face the table at rest, coil during preparation, then unwind.
    const coil = .5 * (ease((phase - .05) / .23) - reset);
    const joints = body(options, shoulderTurn * (swing(shoulderOffset) - coil), hipTurn * (swing(hipOffset) - coil), planted);
    const y = rise * (1 - u) - finish;
    // Extend the arm during a low backswing if the contact bend cannot reach it.
    const radius = Math.sqrt(Math.max(.08 ** 2, reach(elbow + extension * (u - .5)) ** 2 - y * y));
    const azimuth = (12 + 124 * u) * rad;
    arm(joints, 1, add(joints[12], -radius * Math.cos(azimuth), y, -radius * Math.sin(azimuth)));
    if (freeArmLow) arm(joints, 0, add(joints[11], 0, .55, -.1));
    return { joints, shift: transfer * swing(hipOffset) };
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
  const { count = 3, velocity = 2.55, pause = .65, strike = .16, freeArmUp = false,
    backswing = 0, recovery = .58 } = options;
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
    const returned = ease((u - contact - .2) / recovery);
    const hit = ease((u - contact + .11) / .22) - returned +
      backswing * (1 - ease((u - contact + .4) / .24) + returned);
    arm(joints, 1, add(joints[12], -.22 + .53 * hit, .21 - .1 * hit, -.22 - .21 * hit));
    return { joints };
  });
}

module.exports = { forehands, stance, serves };
