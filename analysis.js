/* Table tennis form analysis: pure functions, no DOM.
 * Input: frames [{t: seconds, lm: [33 x {x,y,z,visibility}] (normalized image), w: [33 x {x,y,z}] (world, metres, hip-centred, y down)}]
 * Works in the browser (window.TTAnalysis) and in Node (module.exports) for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TTAnalysis = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const G = 9.81;
  const KEY = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
  const DEG = 180 / Math.PI;

  // ---------- vector + stats helpers ----------
  const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: (a.z || 0) - (b.z || 0) });
  const dot = (a, b) => a.x * b.x + a.y * b.y + (a.z || 0) * (b.z || 0);
  const len = (a) => Math.sqrt(dot(a, a));
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z || 0) + (b.z || 0)) / 2 });
  const height = (p) => -p.y; // world y points down

  function angleAt(a, b, c) {
    const u = sub(a, b), w = sub(c, b);
    const d = dot(u, w) / (len(u) * len(w) || 1);
    return Math.acos(Math.max(-1, Math.min(1, d))) * DEG;
  }
  function median(arr) {
    const s = arr.filter(Number.isFinite).sort((a, b) => a - b);
    if (!s.length) return NaN;
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function std(arr) {
    const s = arr.filter(Number.isFinite);
    if (s.length < 2) return NaN;
    const m = s.reduce((a, b) => a + b, 0) / s.length;
    return Math.sqrt(s.reduce((a, b) => a + (b - m) ** 2, 0) / (s.length - 1));
  }
  function movingAvg(arr, k) {
    const half = k >> 1, n = arr.length, out = new Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) { s += arr[j]; c++; }
      out[i] = s / c;
    }
    return out;
  }
  function idxAt(t, time) {
    let lo = 0, hi = t.length - 1;
    if (time <= t[0]) return 0;
    if (time >= t[hi]) return hi;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] < time) lo = m; else hi = m; }
    return time - t[lo] < t[hi] - time ? lo : hi;
  }
  function argBest(arr, i0, i1, better) {
    let best = i0;
    for (let i = i0; i <= i1; i++) if (better(arr[i], arr[best])) best = i;
    return best;
  }
  const argmax = (arr, i0, i1) => argBest(arr, i0, i1, (a, b) => a > b);
  const argmin = (arr, i0, i1) => argBest(arr, i0, i1, (a, b) => a < b);

  function speedOf(pts, t) {
    const n = pts.length, out = new Array(n).fill(0);
    for (let i = 1; i < n - 1; i++) out[i] = len(sub(pts[i + 1], pts[i - 1])) / Math.max(t[i + 1] - t[i - 1], 1e-6);
    if (n > 2) { out[0] = out[1]; out[n - 1] = out[n - 2]; }
    return out;
  }
  function upVelOf(pts, t) {
    const n = pts.length, out = new Array(n).fill(0);
    for (let i = 1; i < n - 1; i++) out[i] = -(pts[i + 1].y - pts[i - 1].y) / Math.max(t[i + 1] - t[i - 1], 1e-6);
    if (n > 2) { out[0] = out[1]; out[n - 1] = out[n - 2]; }
    return out;
  }
  function findPeaks(arr, t, thr, minSep) {
    const c = [];
    for (let i = 1; i < arr.length - 1; i++) if (arr[i] >= thr && arr[i] >= arr[i - 1] && arr[i] >= arr[i + 1]) c.push(i);
    c.sort((a, b) => arr[b] - arr[a]);
    const acc = [];
    for (const i of c) if (acc.every((a) => Math.abs(t[a] - t[i]) >= minSep)) acc.push(i);
    return acc.sort((a, b) => a - b);
  }
  function yawRange(W, a, b, i0, i1) {
    // rotation of the line a->b in the horizontal (x,z) plane, unwrapped
    let prev = null, off = 0, lo = Infinity, hi = -Infinity;
    for (let i = i0; i <= i1; i++) {
      const v = sub(W[i][b], W[i][a]);
      let y = Math.atan2(v.z, v.x) * DEG;
      if (prev !== null) { const d = y + off - prev; if (d > 180) off -= 360; else if (d < -180) off += 360; }
      y += off; prev = y;
      lo = Math.min(lo, y); hi = Math.max(hi, y);
    }
    return hi - lo;
  }
  function grade(v, good, warn) {
    if (!Number.isFinite(v)) return 'na';
    if (v >= good[0] && v <= good[1]) return 'good';
    if (warn && v >= warn[0] && v <= warn[1]) return 'warn';
    return 'bad';
  }
  function sides(hand) {
    const r = hand !== 'left';
    return { sh: r ? 12 : 11, el: r ? 14 : 13, wr: r ? 16 : 15, fsh: r ? 11 : 12, fel: r ? 13 : 14, fwr: r ? 15 : 16 };
  }
  const kneeAngle = (f) => (angleAt(f[23], f[25], f[27]) + angleAt(f[24], f[26], f[28])) / 2;

  // ---------- preparation ----------
  function prepare(frames, aspect) {
    aspect = aspect || 16 / 9;
    const detected = frames.filter((f) => f && f.w && f.lm);
    // Repeated video timestamps must not change the smoothing window or velocity.
    const valid = [];
    for (const f of detected) {
      if (Number.isFinite(f.t) && (!valid.length || f.t > valid[valid.length - 1].t)) valid.push(f);
    }
    if (detected.length >= 10 && valid.length < 10) return { ok: false, reason: "Not enough distinct frame times. Check the video timestamps." };
    const n = valid.length;
    if (n < 10) return { ok: false, reason: 'Not enough frames with a detected body (' + n + '). Make sure your whole body is in view.' };
    const t = valid.map((f) => f.t);
    const dur = t[n - 1] - t[0];
    const fps = (n - 1) / Math.max(dur, 1e-6);
    const k = Math.max(3, Math.round(fps * 0.1) | 1);
    const W = Array.from({ length: n }, () => new Array(33));
    const P = Array.from({ length: n }, () => new Array(33));
    for (let j = 0; j < 33; j++) {
      const wx = movingAvg(valid.map((f) => f.w[j].x), k);
      const wy = movingAvg(valid.map((f) => f.w[j].y), k);
      const wz = movingAvg(valid.map((f) => f.w[j].z), k);
      const px = movingAvg(valid.map((f) => f.lm[j].x * aspect), k);
      const py = movingAvg(valid.map((f) => f.lm[j].y), k);
      for (let i = 0; i < n; i++) {
        W[i][j] = { x: wx[i], y: wy[i], z: wz[i] };
        P[i][j] = { x: px[i], y: py[i] };
      }
    }
    let vs = 0, vc = 0;
    for (const f of valid) for (const j of KEY) { const v = f.lm[j].visibility; vs += v == null ? 1 : v; vc++; }
    const S = median(W.map((f) => len(sub(f[11], f[12]))));
    const T = median(W.map((f) => len(sub(mid(f[11], f[12]), mid(f[23], f[24])))));
    const T2 = median(P.map((f) => len(sub(mid(f[11], f[12]), mid(f[23], f[24])))));
    const quality = { detected: detected.length / frames.length, visibility: vs / vc, fps, duration: dur, warnings: [] };
    if (quality.detected < 0.8) quality.warnings.push('Your body was only found in ' + Math.round(quality.detected * 100) + '% of frames. Keep your whole body in frame.');
    if (quality.visibility < 0.65) quality.warnings.push('Some joints were hard to see (often legs or the far arm). Film from further back with brighter light.');
    if (fps < 20) quality.warnings.push('Only ' + Math.round(fps) + ' frames per second were analysed. Fast swings get blurred into fewer points. Choose a slower analysis speed.');
    return { ok: true, t, W, P, n, fps, S, T, T2, quality };
  }

  // ---------- coaching text ----------
  const TIPS = {
    elbowStraight: { issue: 'Your arm is too straight at contact', fix: 'Keep a relaxed bend of about 100–130°. A straight, locked arm loses control and can’t use the forearm to add speed and spin at contact.', drill: 'Shadow play: do 3 × 20 forehands in front of a mirror, keeping the "V" in your elbow the same through contact. Then do multiball and say "V" at each hit.' },
    elbowCramped: { issue: 'Your arm is cramped at contact', fix: 'The ball is getting too close to your body. Move your feet so you meet it about a forearm-and-a-half in front of your hip, instead of squeezing your arm.', drill: 'Side-step drill: your partner alternates balls to the middle and the forehand corner. Step out with your feet every time before you swing.' },
    kneesUpright: { issue: 'You’re standing too tall', fix: 'Bend your knees until they sit at about 130–150°. Your legs start the stroke: push off the back leg into the turn.', drill: 'Do 3 × 30 s wall sits. Then hit forehand counters while keeping your head at the same height for the whole rally.' },
    kneesDeep: { issue: 'You’re crouching very low', fix: 'Going this deep makes it slow to move and recover. Come up slightly to an athletic crouch with knees at about 130–150°.', drill: 'Do 3 × 30 s of ready-position hops: small, quick and on the balls of your feet.' },
    shoulderTurn: { issue: 'Your upper body isn’t turning much', fix: 'Turn your shoulders back as you start the backswing, then rotate them through toward the target. Your body should carry your arm. The arm doesn’t swing on its own.', drill: 'Hold the bat against your chest and do 3 × 15 slow shadow strokes using only your trunk. Then add the arm.' },
    hipTurn: { issue: 'Your hips aren’t turning much', fix: 'Your hips should start the turn just before your shoulders. Rotate on the ball of your back foot and move your weight from the back leg to the front leg.', drill: 'Shadow strokes, saying "hip – shoulder – arm" out loud on each one to practise the order. Then 2 minutes of multiball using the same rhythm.' },
    flatPath: { issue: 'Your swing is too flat for topspin', fix: 'Start with the bat at about hip height and brush up and forward through the ball. For a loop, the bat should rise about half your torso height or more.', drill: 'Multiball against backspin. It forces a low-to-high swing; otherwise the ball goes into the net.' },
    steepPath: { issue: 'Your swing is very vertical for a drive', fix: 'A drive should go mostly forward. Keep the bat face a little closed and swing toward the target, not up toward the ceiling.', drill: 'Forehand-to-forehand counter-hitting, aiming to keep 20 balls in a row low over the net.' },
    shortFinish: { issue: 'Your follow-through stops short', fix: 'Finish with the bat in front of your face, around forehead height (the "salute" position), and let your arm decelerate naturally.', drill: 'Shadow play: hold the finish position for 1 second after every stroke, 3 × 15.' },
    noCross: { issue: 'You’re not finishing across your body', fix: 'Swing through toward your free shoulder. Stopping out to the side usually means the arm did the work without the body turning.', drill: 'Put a towel under your free arm and do multiball. Rotate so that the bat finishes near the towel.' },
    inconsistent: { issue: 'Your swing changes a lot from stroke to stroke', fix: 'Pick one stroke shape and repeat it at moderate speed before you add power. Repeating the same stroke builds consistency.', drill: 'Hit 50 forehands to one spot at 70% power and count your errors. Increase speed only when you get under 5 errors.' },
    narrowStance: { issue: 'Your stance is too narrow', fix: 'Put your feet about 1.5× shoulder width apart, so you can rotate and push off without losing balance.', drill: 'Put tape on the floor at 1.5× shoulder width and keep your feet near it during footwork drills.' },
    wideStance: { issue: 'Your stance is very wide', fix: 'A very wide base makes your first step slow. Bring your feet in to about 1.5–2× shoulder width.', drill: 'Practise split-step timing: hop into stance as your opponent hits, landing at a medium width.' },
    upright: { issue: 'You’re standing up straight in the ready position', fix: 'Lean forward about 15–30° from the hips, with your chest over your knees and your weight forward.', drill: 'Before each serve receive, check that your nose is over your knees and your bat is above the table.' },
    leanTooMuch: { issue: 'You’re leaning too far forward', fix: 'Folding over too far forward makes it hard to rotate. Keep a flatter back and lean about 15–30° forward.', drill: 'Shadow footwork in front of a mirror, checking your torso angle every few steps.' },
    offBalance: { issue: 'Your weight isn’t centred over your feet', fix: 'Keep your hips between your feet so you can push off in either direction.', drill: 'Falkenberg footwork drill (backhand, pivot forehand, wide forehand) at slow speed, focusing on staying centred.' },
    flatFooted: { issue: 'You may be flat-footed', fix: 'Stay up on the balls of your feet with your heels light. This is what lets you move quickly. (This reading is rough and depends on the camera angle.)', drill: 'Do 30 s of small, continuous bounces in the ready position. Then start each rally doing the same.' },
    popUp: { issue: 'You stand up when you move', fix: 'Keep the same knee bend while stepping. Standing up wastes time and changes the height of your eyes.', drill: 'Side-to-side shuffles with a hand touching the table edge, so your height stays the same.' },
    lowToss: { issue: 'Your toss may be too low', fix: 'The rules require the ball to rise at least 16 cm after it leaves your palm. Toss higher, and close to vertically, so the umpire can see it clearly.', drill: 'Toss 20 balls against a wall with a tape mark 20 cm above your hand height, without hitting the ball.' },
    notStill: { issue: 'Your hand isn’t still before the toss', fix: 'The ball must rest on your open, still palm before you toss it. Pause for about half a second, then toss.', drill: 'Before every practice serve, count "one" with your palm completely still, then toss.' },
    angledToss: { issue: 'Your toss isn’t vertical', fix: 'The rules require a toss that is "near vertical". Toss straight up, not toward yourself or back over your shoulder.', drill: 'Stand next to a door frame and toss parallel to the edge of the frame.' },
    hitRising: { issue: 'You may be hitting the ball on the way up', fix: 'You must strike the ball as it falls. Wait for it to drop. That also gives you more control over the contact.', drill: 'Toss and let the ball bounce on the table without hitting it, to learn the timing of its fall. Then hit it as it falls.' },
    freeArmUp: { issue: 'Your free arm is still up at contact', fix: 'Move your free arm out of the way once you’ve tossed. Hiding the ball with the free arm is illegal, and it also blocks your rotation.', drill: 'Practise serves where you drop your free hand to your hip right after the toss.' },
    serveUpright: { issue: 'You’re standing tall while serving', fix: 'Bend your knees and get low. Dropping your body helps you hide the contact and lets you brush under or around the ball.', drill: 'Do 20 serves with your chin no higher than the bat at contact.' },
  };

  function pack(id, def, value, extra) {
    const status = grade(value, def.good, def.warn);
    const tip = status === 'good' || status === 'na' ? null : (def.tip ? def.tip(value) : null);
    return Object.assign({ id, label: def.label, value, unit: def.unit, digits: def.digits, target: def.target, status, tip, note: def.note || '', info: !!def.info }, extra || {});
  }

  function aggregate(defs, items, mode) {
    const metrics = [];
    for (const id of Object.keys(defs)) {
      const vals = items.map((s) => s.values[id]).filter(Number.isFinite);
      if (!vals.length) continue;
      metrics.push(pack(id, defs[id], median(vals), { perItem: vals }));
    }
    return metrics;
  }

  function finish(mode, metrics, items, extra) {
    const graded = metrics.filter((m) => m.status !== 'na' && !m.info);
    const score = graded.length ? Math.round((100 * graded.reduce((a, m) => a + (m.status === 'good' ? 1 : m.status === 'warn' ? 0.5 : 0), 0)) / graded.length) : null;
    const rank = { bad: 0, warn: 1 };
    const focus = metrics.filter((m) => m.tip).sort((a, b) => rank[a.status] - rank[b.status] || (a.priority || 9) - (b.priority || 9)).slice(0, 3).map((m) => Object.assign({ metric: m.label, status: m.status }, m.tip));
    const headline = score == null ? 'Nothing to score' : score >= 85 ? 'Solid fundamentals: keep refining' : score >= 60 ? 'Good base, with a few clear things to fix' : 'Several fundamentals need work. Start with the top item.';
    return Object.assign({ ok: true, mode, score, headline, metrics, items, focus }, extra);
  }

  // ---------- forehand ----------
  function forehandDefs(style) {
    const topspin = style !== 'drive';
    return {
      elbow: { label: 'Elbow angle at contact', unit: '°', digits: 0, target: '95–135°', good: [95, 135], warn: [80, 155], priority: 2, note: '180° = fully straight arm', tip: (v) => (v > 135 ? TIPS.elbowStraight : TIPS.elbowCramped) },
      knee: { label: 'Knee bend (lowest, backswing)', unit: '°', digits: 0, target: '120–155°', good: [120, 155], warn: [105, 165], priority: 3, note: '180° = straight leg. Higher means standing taller.', tip: (v) => (v > 155 ? TIPS.kneesUpright : TIPS.kneesDeep) },
      shoulderTurn: { label: 'Shoulder rotation', unit: '°', digits: 0, target: '≥ 45°', good: [45, 400], warn: [25, 45], priority: 1, tip: () => TIPS.shoulderTurn, note: 'Approximate, because depth is estimated from a single camera' },
      hipTurn: { label: 'Hip rotation', unit: '°', digits: 0, target: '≥ 20°', good: [20, 400], warn: [10, 20], priority: 4, tip: () => TIPS.hipTurn, note: 'Approximate, because depth is estimated from a single camera' },
      lowHigh: topspin
        ? { label: 'Low-to-high swing path', unit: '× torso', digits: 2, target: '≥ 0.55', good: [0.55, 9], warn: [0.3, 0.55], priority: 2, tip: () => TIPS.flatPath }
        : { label: 'Swing path rise', unit: '× torso', digits: 2, target: '0.15–0.7', good: [0.15, 0.7], warn: [0.05, 0.9], priority: 5, tip: (v) => (v > 0.7 ? TIPS.steepPath : TIPS.shortFinish) },
      finish: topspin
        ? { label: 'Follow-through height', unit: '× torso', digits: 2, target: '≥ 0.15 above shoulder', good: [0.15, 9], warn: [-0.05, 0.15], priority: 3, tip: () => TIPS.shortFinish }
        : { label: 'Follow-through height', unit: '× torso', digits: 2, target: '≥ −0.1 vs shoulder', good: [-0.1, 9], warn: [-0.3, -0.1], priority: 3, tip: () => TIPS.shortFinish },
      across: { label: 'Finish across body', unit: '× shoulder', digits: 2, target: '≤ 0.4', good: [-9, 0.4], warn: [0.4, 0.75], priority: 4, tip: () => TIPS.noCross, note: 'How far the wrist travels toward your free side (0 = middle of your chest)' },
      speed: { label: 'Peak wrist speed', unit: 'm/s', digits: 1, target: 'information only', info: true, good: [-Infinity, Infinity], priority: 9, note: 'Relative to your hips. Higher usually means more racket speed.' },
    };
  }

  function analyzeForehand(prep, opts) {
    const s = sides(opts.hand), { t, W, S, T } = prep, n = prep.n;
    const wr = W.map((f) => f[s.wr]);
    const spd = movingAvg(speedOf(wr, t), 3);
    const lat = W.map((f) => {
      const ax = sub(f[s.sh], f[s.fsh]); const l = len(ax) || 1;
      return dot(sub(f[s.wr], mid(f[11], f[12])), { x: ax.x / l, y: ax.y / l, z: ax.z / l }) / (S || 0.35);
    });
    const hWr = wr.map(height), hSh = W.map((f) => height(f[s.sh]));
    const maxS = Math.max.apply(null, spd);
    const thr = Math.max(1.2, 0.45 * maxS);
    const peaks = findPeaks(spd, t, thr, 0.6);
    const defs = forehandDefs(opts.style);
    const items = [], markers = [];
    let skipped = 0;
    for (const p of peaks) {
      const i0 = idxAt(t, t[p] - 0.8), i1 = idxAt(t, t[p] + 0.6);
      const iB = argmax(lat, i0, p);
      if (lat[iB] < 0.35) { skipped++; markers.push({ t: t[p], label: 'other', kind: 'skip' }); continue; }
      const iF = argmax(hWr, p, i1);
      // A fast outward recovery can reuse the preceding hit's backswing.
      // Ignore it when the wrist is already descending and returning to the playing side.
      if (items.length && t[iB] <= items[items.length - 1].t && iF === p && lat[p] > lat[p - 1]) continue;
      const iLow = argmin(hWr, idxAt(t, t[iB] - 0.2), p);
      let knee = Infinity;
      for (let i = iB; i <= p; i++) knee = Math.min(knee, kneeAngle(W[i]));
      let across = Infinity;
      for (let i = p; i <= i1; i++) across = Math.min(across, lat[i]);
      const values = {
        elbow: angleAt(W[p][s.sh], W[p][s.el], W[p][s.wr]),
        knee,
        shoulderTurn: yawRange(W, s.fsh, s.sh, iB, Math.max(iF, p)),
        hipTurn: yawRange(W, s.fsh === 11 ? 23 : 24, s.sh === 12 ? 24 : 23, iB, Math.max(iF, p)),
        lowHigh: (hWr[iF] - hWr[iLow]) / T,
        finish: (hWr[iF] - hSh[iF]) / T,
        across,
        speed: spd[p],
      };
      const num = items.length + 1;
      items.push({ num, t: t[p], tStart: t[iB], tEnd: t[iF], values, statuses: Object.fromEntries(Object.keys(values).map((k) => [k, grade(values[k], defs[k].good, defs[k].warn)])) });
      markers.push({ t: t[p], label: '#' + num, kind: 'hit' });
    }
    if (!items.length) {
      return { ok: false, mode: 'forehand', reason: peaks.length ? 'Swings were found, but none looked like a forehand (' + skipped + ' skipped). Check that you chose the right playing hand.' : 'No fast swings were found. Make sure the clip shows full-speed forehands, and that your playing arm is visible.', series: { t, y: spd, label: 'Wrist speed', unit: 'm/s', thr }, markers };
    }
    const metrics = aggregate(defs, items, 'forehand');
    for (const m of metrics) m.priority = defs[m.id].priority;
    if (items.length >= 3) {
      const cv = std(items.map((i) => i.values.speed)) / median(items.map((i) => i.values.speed));
      const es = std(items.map((i) => i.values.elbow));
      const c = Math.max(cv * 100, es);
      metrics.push(pack('consistency', { label: 'Stroke-to-stroke variation', unit: 'pts', digits: 0, target: '≤ 15', good: [0, 15], warn: [15, 25], tip: () => TIPS.inconsistent, note: 'The larger of: % variation in speed, or degrees of spread in elbow angle' }, c, { priority: 5 }));
    }
    return finish('forehand', metrics, items, { countLabel: items.length + ' forehand' + (items.length > 1 ? 's' : '') + (skipped ? ' (' + skipped + ' other swing' + (skipped > 1 ? 's' : '') + ' skipped)' : ''), series: { t, y: spd, label: 'Playing-wrist speed', unit: 'm/s', thr }, markers });
  }

  // ---------- ready stance / footwork ----------
  const STANCE_DEFS = {
    width: { label: 'Stance width', unit: '× shoulder', digits: 2, target: '1.4–2.2', good: [1.4, 2.2], warn: [1.15, 2.6], priority: 1, tip: (v) => (v < 1.4 ? TIPS.narrowStance : TIPS.wideStance) },
    knee: { label: 'Knee bend (ready)', unit: '°', digits: 0, target: '125–155°', good: [125, 155], warn: [110, 165], priority: 1, tip: (v) => (v > 155 ? TIPS.kneesUpright : TIPS.kneesDeep) },
    lean: { label: 'Forward lean', unit: '°', digits: 0, target: '10–35°', good: [10, 35], warn: [5, 45], priority: 2, tip: (v) => (v < 10 ? TIPS.upright : TIPS.leanTooMuch) },
    balance: { label: 'Hips centred over feet', unit: '× shoulder', digits: 2, target: '≤ 0.25 off-centre', good: [0, 0.25], warn: [0.25, 0.4], priority: 3, tip: () => TIPS.offBalance },
    balls: { label: 'Heels light (on balls of feet)', unit: '% of time', digits: 0, target: '≥ 40%', good: [40, 100], warn: [0, 40], priority: 6, tip: () => TIPS.flatFooted, note: 'Low confidence, because heel lift is hard to see on video' },
    moveKnee: { label: 'Staying low while moving', unit: '° knee rise', digits: 0, target: '≤ 8°', good: [-Infinity, 8], warn: [8, 15], priority: 2, tip: () => TIPS.popUp, note: 'How much your knees straighten when you move, compared with when you’re still' },
  };

  function analyzeStance(prep, opts) {
    const s = sides(opts.hand), { t, W, P, S, T2, n } = prep;
    const knees = W.map(kneeAngle);
    const hip2 = P.map((f) => mid(f[23], f[24]));
    const hipSpd = speedOf(hip2, t).map((v) => v / (T2 || 0.2));
    const wrSpd = speedOf(W.map((f) => f[s.wr]), t);
    const moving = hipSpd.map((v) => v > 0.8);
    const still = moving.map((m, i) => !m && wrSpd[i] < 1.0);
    const pick = (arr, mask) => arr.filter((_, i) => mask[i]);
    const useMask = still.filter(Boolean).length >= 10 ? still : moving.map(() => true);
    const width = W.map((f) => len(sub(f[27], f[28])) / (S || 0.35));
    const lean = W.map((f) => { const u = sub(mid(f[11], f[12]), mid(f[23], f[24])); return Math.acos(Math.max(-1, Math.min(1, -u.y / (len(u) || 1)))) * DEG; });
    const balance = W.map((f) => { const a = mid(f[27], f[28]), h = mid(f[23], f[24]); return Math.hypot(a.x - h.x, a.z - h.z) / (S || 0.35); });
    const balls = W.map((f) => ((f[31].y - f[29].y) > 0.015 || (f[32].y - f[30].y) > 0.015 ? 1 : 0));
    const values = {
      width: median(pick(width, useMask)),
      knee: median(pick(knees, useMask)),
      lean: median(pick(lean, useMask)),
      balance: median(pick(balance, useMask)),
      balls: (100 * pick(balls, useMask).reduce((a, b) => a + b, 0)) / Math.max(1, pick(balls, useMask).length),
    };
    const nMove = moving.filter(Boolean).length, nStill = still.filter(Boolean).length;
    if (nMove >= 8 && nStill >= 8) values.moveKnee = median(pick(knees, moving)) - median(pick(knees, still));
    const metrics = [];
    for (const id of Object.keys(STANCE_DEFS)) if (id in values) { const m = pack(id, STANCE_DEFS[id], values[id]); m.priority = STANCE_DEFS[id].priority; metrics.push(m); }
    // movement bursts as markers
    const markers = [];
    let inMove = false;
    for (let i = 0; i < n; i++) {
      if (moving[i] && !inMove) { markers.push({ t: t[i], label: 'move', kind: 'move' }); inMove = true; }
      else if (!moving[i]) inMove = false;
    }
    return finish('stance', metrics, [], { countLabel: Math.round(prep.quality.duration) + ' s analysed, ' + Math.round((100 * nMove) / n) + '% of it moving', series: { t, y: knees, label: 'Knee angle', unit: '°', band: [125, 155] }, markers });
  }

  // ---------- serve ----------
  const SERVE_DEFS = {
    toss: { label: 'Toss height (estimated)', unit: 'cm', digits: 0, target: '≥ 16 cm (legal minimum)', good: [18, 400], warn: [13, 18], priority: 1, tip: () => TIPS.lowToss, note: 'Worked out from how fast your hand moves up at release. Treat it as a rough guide: it tends to read about 1–2 cm low, so the warning band starts at 13 cm.' },
    still: { label: 'Hand still before toss', unit: 's', digits: 1, target: '≥ 0.3 s', good: [0.3, 99], warn: [0.15, 0.3], priority: 2, tip: () => TIPS.notStill },
    vertical: { label: 'Toss verticality', unit: '%', digits: 0, target: '≥ 85%', good: [85, 100], warn: [70, 85], priority: 3, tip: () => TIPS.angledToss },
    timing: { label: 'Contact after toss peak', unit: 's', digits: 2, target: '≥ 0 s (ball falling)', good: [0, 9], warn: [-0.06, 0], priority: 1, tip: () => TIPS.hitRising, note: 'Negative means contact came before the estimated top of the toss' },
    freeArm: { label: 'Free hand at contact', unit: 'cm vs shoulder', digits: 0, target: 'below shoulder', good: [-999, 0], warn: [0, 10], priority: 2, tip: () => TIPS.freeArmUp },
    knee: { label: 'Knee bend at contact', unit: '°', digits: 0, target: '≤ 160°', good: [0, 160], warn: [160, 170], priority: 4, tip: () => TIPS.serveUpright },
  };

  function analyzeServe(prep, opts) {
    const s = sides(opts.hand), { t, W } = prep;
    const fw = W.map((f) => f[s.fwr]);
    const up = movingAvg(upVelOf(fw, t), 3);
    const fSpd = movingAvg(speedOf(fw, t), 3);
    const pSpd = movingAvg(speedOf(W.map((f) => f[s.wr]), t), 3);
    const tosses = findPeaks(up, t, 0.9, 1.5);
    const items = [], markers = [];
    for (const k of tosses) {
      let iS = k; while (iS > 0 && up[iS - 1] > 0.1) iS--;
      let iE = k; while (iE < prep.n - 1 && up[iE + 1] > 0.1) iE++;
      let iStill = iS; while (iStill > 0 && fSpd[iStill - 1] < 0.3) iStill--;
      const v = up[k];
      const apexT = t[k] + v / G;
      const c0 = k + 1, c1 = idxAt(t, t[k] + 1.6);
      let values = {
        toss: ((v * v) / (2 * G)) * 100,
        still: t[iS] - t[iStill],
        vertical: (() => { const d = sub(fw[iE], fw[iS]); return (100 * Math.max(0, -d.y)) / (len(d) || 1); })(),
      };
      let tc = null;
      if (c1 > c0) {
        const ic = argmax(pSpd, c0, c1);
        if (pSpd[ic] > 1.0) {
          tc = t[ic];
          values.timing = t[ic] - apexT;
          values.freeArm = (height(W[ic][s.fwr]) - height(W[ic][s.fsh])) * 100;
          values.knee = kneeAngle(W[ic]);
        }
      }
      const num = items.length + 1;
      items.push({ num, t: tc || t[k], tStart: t[iStill], tEnd: tc || t[iE], values, statuses: Object.fromEntries(Object.keys(values).map((id) => [id, grade(values[id], SERVE_DEFS[id].good, SERVE_DEFS[id].warn)])) });
      markers.push({ t: t[k], label: 'toss ' + num, kind: 'toss' });
      if (tc) markers.push({ t: tc, label: 'hit ' + num, kind: 'hit' });
    }
    if (!items.length) return { ok: false, mode: 'serve', reason: 'No ball toss was found. Make sure your free hand is visible and that you chose the right playing hand.', series: { t, y: up, label: 'Free-hand upward speed', unit: 'm/s', thr: 0.9 }, markers };
    const metrics = aggregate(SERVE_DEFS, items, 'serve');
    for (const m of metrics) m.priority = SERVE_DEFS[m.id].priority;
    return finish('serve', metrics, items, { countLabel: items.length + ' serve' + (items.length > 1 ? 's' : ''), series: { t, y: up, label: 'Free-hand upward speed', unit: 'm/s', thr: 0.9 }, markers });
  }

  function analyze(frames, opts) {
    opts = Object.assign({ mode: 'forehand', hand: 'right', style: 'topspin', aspect: 16 / 9 }, opts);
    const prep = prepare(frames, opts.aspect);
    if (!prep.ok) return { ok: false, mode: opts.mode, reason: prep.reason };
    const fn = opts.mode === 'serve' ? analyzeServe : opts.mode === 'stance' ? analyzeStance : analyzeForehand;
    const r = fn(prep, opts);
    r.quality = prep.quality;
    r.defs = opts.mode === 'serve' ? SERVE_DEFS : opts.mode === 'stance' ? STANCE_DEFS : forehandDefs(opts.style);
    return r;
  }

  return { analyze, prepare, angleAt, findPeaks, yawRange, grade, TIPS };
});
