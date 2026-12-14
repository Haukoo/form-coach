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
  const height = (p) => p ? -p.y : null; // world y points down
  const finite = Number.isFinite;
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const distance = (a, b) => a && b ? len(sub(a, b)) : null;
  const center = (f, j) => f[j] && f[j + 1] ? mid(f[j], f[j + 1]) : null;
  const torso = (f) => distance(center(f, 11), center(f, 23));

  function angleAt(a, b, c) {
    if (!a || !b || !c) return null;
    const u = sub(a, b), w = sub(c, b);
    const norm = len(u) * len(w);
    if (!norm) return null;
    const d = dot(u, w) / norm;
    return Math.acos(Math.max(-1, Math.min(1, d))) * DEG;
  }
  function median(arr) {
    const s = arr.filter(Number.isFinite).sort((a, b) => a - b);
    if (!s.length) return null;
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function std(arr) {
    const s = arr.filter(Number.isFinite);
    if (s.length < 2) return null;
    const m = s.reduce((a, b) => a + b, 0) / s.length;
    return Math.sqrt(s.reduce((a, b) => a + (b - m) ** 2, 0) / (s.length - 1));
  }
  // Centred quadratic Savitzky–Golay filter. Shrink symmetrically at
  // boundaries so a masked interval never pulls a peak across the gap.
  function smoothTrack(track, t, radius) {
    const weights = [];
    return track.map((p, i) => {
      if (!p) return null;
      let h = 0;
      while (h < radius && track[i - h - 1] && track[i + h + 1] &&
        t[i - h] - t[i - h - 1] <= .15 && t[i + h + 1] - t[i + h] <= .15) h++;
      if (h < 2) return p;
      const n = 2 * h + 1;
      const kernel = weights[h] ||= Array.from({ length: n }, (_, j) =>
        (3 * (3 * n * n - 7) - 60 * (j - h) ** 2) / (4 * n * (n * n - 4)));
      const out = new Array(p.length).fill(0);
      for (let j = 0; j < n; j++) {
        const q = track[i + j - h];
        for (let k = 0; k < out.length; k++) out[k] += kernel[j] * q[k];
      }
      return out;
    });
  }

  function bridge(track, t, fps) {
    let last = -1;
    for (let i = 0; i < track.length; i++) {
      if (!track[i]) continue;
      // Count the missing samples, excluding one normal frame interval.
      if (last >= 0 && i > last + 1 && t[i] - t[last] - 1 / fps <= .15 + 1e-8) {
        for (let j = last + 1; j < i; j++) {
          const u = (t[j] - t[last]) / (t[i] - t[last]);
          track[j] = track[last].map((v, k) => v + u * (track[i][k] - v));
        }
      }
      last = i;
    }
  }
  function idxAt(t, time) {
    let lo = 0, hi = t.length - 1;
    if (time <= t[0]) return 0;
    if (time >= t[hi]) return hi;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] < time) lo = m; else hi = m; }
    return time - t[lo] < t[hi] - time ? lo : hi;
  }
  function argBest(arr, i0, i1, better) {
    let best = null;
    for (let i = i0; i <= i1; i++) {
      if (finite(arr[i]) && (best === null || better(arr[i], arr[best]))) best = i;
    }
    return best;
  }
  const argmax = (arr, i0, i1) => argBest(arr, i0, i1, (a, b) => a > b);
  const argmin = (arr, i0, i1) => argBest(arr, i0, i1, (a, b) => a < b);

  function derivative(pts, t, diff) {
    return pts.map((p, i) => {
      const l = Math.max(0, i - 1), r = Math.min(i + 1, t.length - 1);
      if (p == null || pts[l] == null || pts[r] == null || t[r] - t[l] > .3) return null;
      return diff(pts[r], pts[l]) / (t[r] - t[l]);
    });
  }
  const speedOf = (pts, t) => derivative(pts, t, distance);
  const upVelOf = (pts, t) => derivative(pts, t, (a, b) => b.y - a.y);
  function findPeaks(arr, t, thr, minSep) {
    const c = [];
    for (let i = 1; i < arr.length - 1; i++) if (arr[i] >= thr && arr[i] >= arr[i - 1] && arr[i] >= arr[i + 1]) c.push(i);
    c.sort((a, b) => arr[b] - arr[a]);
    const acc = [];
    for (const i of c) if (acc.every((a) => Math.abs(t[a] - t[i]) >= minSep)) acc.push(i);
    return acc.sort((a, b) => a - b);
  }
  function yawSeries(W, a, b) {
    let prev = null;
    return W.map(f => {
      if (!f[a] || !f[b]) return null;
      const v = sub(f[b], f[a]);
      if (Math.hypot(v.x, v.z) < .01) return null;
      let y = Math.atan2(v.z, v.x) * DEG;
      if (prev !== null) y += 360 * Math.round((prev - y) / 360);
      return prev = y;
    });
  }
  function range(arr, start, end) {
    const lo = argmin(arr, start, end), hi = argmax(arr, start, end);
    return lo == null ? null : arr[hi] - arr[lo];
  }
  function yawRange(W, a, b, i0, i1) {
    return range(yawSeries(W, a, b), i0, i1);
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
  const kneeAngle = (f) => median([angleAt(f[23], f[25], f[27]), angleAt(f[24], f[26], f[28])]);

  function cameraView(W, P) {
    // Cancel image scale with torso length in each coordinate system.
    const ratios = W.map((f, i) => {
      const scale = torso(P[i]) && torso(f) / torso(P[i]);
      if (!scale) return null;
      return median([11, 23].map(j => {
        const width = distance(f[j], f[j + 1]);
        return width > .05 ? clamp(scale * distance(P[i][j], P[i][j + 1]) / width) : null;
      }));
    }).filter(finite);
    const r = median(ratios);
    if (r === null) return { kind: 'diagonal', confidence: 0, note: 'View unknown. Keep both shoulders and hips in frame.' };
    const kind = r < .42 ? 'side' : r > .92 ? 'front' : 'diagonal';
    const margin = Math.min(Math.abs(r - .42), Math.abs(r - .92));
    const spread = median(ratios.map(v => Math.abs(v - r)));
    const confidence = clamp(ratios.length / W.length * (.5 + .5 * clamp(margin / .08)) * (1 - 2 * spread));
    const note = kind === 'diagonal' ? 'A diagonal view helps show both body turn and arm motion.'
      : 'Rotation is hard to judge from this angle. Try filming diagonally at about 45°.';
    return { kind, confidence, note };
  }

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
    const radius = Math.max(2, Math.min(12, Math.round(fps * .065)));
    const W = Array.from({ length: n }, () => new Array(33));
    const P = Array.from({ length: n }, () => new Array(33));
    const visibility = Array.from({ length: n }, () => new Array(33));
    for (let j = 0; j < 33; j++) {
      const track = valid.map(({ w, lm }, i) => {
        const a = w[j], b = lm[j];
        const point = a && b && [a.x, a.y, a.z, b.x * aspect, b.y];
        const v = Math.min(a?.visibility ?? 1, b?.visibility ?? 1);
        visibility[i][j] = point && point.every(finite) && finite(v) ? clamp(v) : 0;
        return visibility[i][j] >= .5 ? point : null;
      });
      bridge(track, t, fps);
      smoothTrack(track, t, radius).forEach((p, i) => {
        W[i][j] = p && { x: p[0], y: p[1], z: p[2] };
        P[i][j] = p && { x: p[3], y: p[4] };
      });
    }
    let vs = 0, vc = 0;
    for (const row of visibility) for (const j of KEY) { vs += row[j]; vc++; }
    const S = median(W.map(f => distance(f[11], f[12])));
    const T = median(W.map(torso)), T2 = median(P.map(torso));
    const view = cameraView(W, P);
    const quality = { detected: detected.length / frames.length, visibility: vs / vc, fps, duration: dur, warnings: [] };
    if (quality.detected < 0.8) quality.warnings.push('Your body was only found in ' + Math.round(quality.detected * 100) + '% of frames. Keep your whole body in frame.');
    if (quality.visibility < 0.65) quality.warnings.push('Some joints were hard to see (often legs or the far arm). Film from further back with brighter light.');
    if (fps < 20) quality.warnings.push('Only ' + Math.round(fps) + ' frames per second were analysed. Fast swings get blurred into fewer points. Film at 60 fps and analyse every frame (Advanced).');
    return { ok: true, t, W, P, n, fps, S, T, T2, quality, visibility, view };
  }

  // ---------- coaching text ----------
  const TIPS = {
    tempo: { issue: 'The swing rhythm looks uneven', fix: 'Give yourself time to prepare, then accelerate smoothly into contact.', drill: 'Shadow ten strokes to a relaxed “back, then hit” beat.' },
    recovery: { issue: 'The bat is slow to return', fix: 'Relax after contact and bring your hand back in front as you reset your feet.', drill: 'Alternate a forehand and a block. Pause in ready position between feeds.' },
    sequencing: { issue: 'The arm may be leading the turn', fix: 'Start from your legs and hips. Let your shoulders follow, then accelerate the hand.', drill: 'Shadow five slow strokes, saying “hips, shoulders, hand” as each moves.' },
    weightTransfer: { issue: 'Little movement toward the front foot', fix: 'Push gently from the playing-side leg and finish balanced over both feet.', drill: 'Shadow a slow forehand and check your balance at the finish.' },
    freeArm: { issue: 'Your free hand drops or trails behind', fix: 'Keep the free hand relaxed in front of the body to help balance the turn.', drill: 'Shadow ten strokes with the free hand near chest height.' },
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

  function aggregate(defs, items) {
    const metrics = [];
    for (const id of Object.keys(defs)) {
      const vals = items.map((s) => s.values[id]).filter(Number.isFinite);
      if (!items.some(s => id in s.values)) continue;
      metrics.push(pack(id, defs[id], median(vals), { perItem: vals }));
    }
    return metrics;
  }

  const WEIGHTS = { high: 1, medium: .7, low: .3 };
  function confidenceFor(metric, prep, items, s, mode) {
    const { id } = metric;
    const legs = [23, 24, 25, 26, 27, 28], trunk = [11, 12, 23, 24];
    const arm = [s.sh, s.el, s.wr];
    const joints = {
      elbow: arm, consistency: arm, speed: [s.wr], tempo: [s.wr], recovery: [s.wr, ...trunk],
      knee: legs, moveKnee: legs, shoulderTurn: [11, 12], hipTurn: [23, 24],
      lowHigh: [s.wr, ...trunk], finish: [s.wr, ...trunk], across: [s.wr, 11, 12],
      sequencing: [...arm, ...trunk], weightTransfer: [...trunk, 27, 28],
      freeArm: mode === 'serve' ? [s.fwr, s.fsh] : [s.fwr, ...trunk],
      width: [11, 12, 27, 28], lean: trunk, balance: [...trunk, 27, 28], balls: [29, 30, 31, 32],
      toss: [s.fwr], still: [s.fwr], vertical: [s.fwr], timing: [s.fwr, s.wr],
    }[id];
    const rating = (confidence, confidenceReason) => ({ confidence, confidenceReason });
    if (!finite(metric.value)) return rating('low', 'Too few usable observations for this measurement.');
    let sum = 0, n = 0;
    function sample(i) {
      const v = Math.min(...joints.map(j => prep.visibility[i][j]));
      sum += v >= .5 ? v : 0;
      n++;
    }
    if (!items.length) {
      for (let i = 0; i < prep.n; i++) sample(i);
    } else for (const item of items) {
      const contactOnly = id === 'elbow' || (mode === 'serve' && ['freeArm', 'knee'].includes(id));
      const from = contactOnly ? item.t : item.tStart;
      const to = contactOnly ? item.t : id === 'recovery' ? item.phases.recovered ?? item.tEnd : item.tEnd;
      for (let i = idxAt(prep.t, from); i <= idxAt(prep.t, to); i++) sample(i);
    }
    const visibility = sum / n;
    if (visibility < .6) return rating('low', 'One or more required joints were often hidden or poorly tracked.');
    const rotation = ['shoulderTurn', 'hipTurn', 'sequencing'].includes(id);
    if (rotation && (prep.view.kind !== 'diagonal' || prep.view.confidence < .35))
      return rating('low', 'Depth is uncertain from this view. Film diagonally to judge the turn.');
    if (id === 'balls') return rating('low', 'Small heel lifts are hard to measure from video.');
    if (id === 'weightTransfer' && prep.view.kind === 'side')
      return rating('low', 'The feet may overlap in a side view.');
    if (id === 'sequencing' && prep.fps < 25)
      return rating('low', 'Too few frames to separate closely timed peaks.');
    if (visibility < .85 || prep.quality.detected < .8)
      return rating('medium', 'Some required joints were only intermittently clear.');
    if (['toss', 'timing', 'weightTransfer'].includes(id) || (id === 'lean' && prep.view.kind === 'front'))
      return rating('medium', 'An indirect estimate from a single camera.');
    return rating('high', 'The required joints were clearly visible.');
  }

  function finish(mode, metrics, items, extra, prep, s) {
    for (const m of metrics) Object.assign(m, confidenceFor(m, prep, items, s, mode));
    const graded = metrics.filter(m => m.status !== 'na' && !m.info);
    const total = graded.reduce((a, m) => a + WEIGHTS[m.confidence], 0);
    const points = graded.reduce((a, m) => a + WEIGHTS[m.confidence] * (m.status === 'good' ? 1 : m.status === 'warn' ? .5 : 0), 0);
    const score = total ? Math.round(100 * points / total) : null;
    const rank = { bad: 0, warn: 1 };
    const focus = metrics.filter(m => m.tip && (m.confidence === 'high' || (m.confidence === 'medium' && m.status === 'bad')))
      .sort((a, b) => rank[a.status] - rank[b.status] || a.priority - b.priority).slice(0, 3)
      .map(m => Object.assign({ metric: m.label, status: m.status }, m.tip));
    const headline = score == null ? 'Nothing to score' : score >= 85 ? 'Solid fundamentals: keep refining' : score >= 60 ? 'Good base, with a few clear things to fix' : 'Several fundamentals need work. Start with the top item.';
    return Object.assign({ ok: true, mode, score, headline, metrics, items, focus }, extra);
  }

  // ---------- stroke events and traces ----------
  const RHYTHM = {
    tempo: { label: 'Backswing / forward time', unit: ': 1', digits: 1, target: '0.7–3.0', good: [.7, 3], warn: [0, Infinity], info: true, priority: 7, tip: () => TIPS.tempo },
    recovery: { label: 'Return to ready', unit: 's', digits: 2, target: '≤ 0.60 s', good: [0, .600001], warn: [0, .850001], priority: 3, tip: () => TIPS.recovery, note: 'From estimated contact to a slow wrist near its ready position.' },
  };

  // Fit a local slope for angular velocity. Differentiating a single
  // pair of frames amplifies even millimetres of noise on the hip line.
  function angularRate(arr, t, fps) {
    const radius = Math.max(1, Math.round(fps * .085));
    return arr.map((v, i) => {
      if (v == null) return null;
      let numerator = 0, denominator = 0;
      for (let j = 1; j <= radius; j++) {
        if (arr[i - j] == null || arr[i + j] == null) break;
        const dt = t[i + j] - t[i - j];
        if (dt > .25) break;
        numerator += dt * (arr[i + j] - arr[i - j]);
        denominator += dt * dt;
      }
      return denominator ? numerator / denominator : null;
    });
  }

  function signals(prep, s) {
    const { W, t, T } = prep;
    const wrist = W.map(f => f[s.wr]);
    // Reflect yaw for a left-handed player. A mirrored swing then has
    // the same signed angular changes as the right-handed original.
    const yaw = j => yawSeries(W, j, j + 1).map(v => v == null ? null : s.sh === 12 ? v : -v);
    const shoulderYaw = yaw(11), hipYaw = yaw(23);
    const elbow = W.map(f => angleAt(f[s.sh], f[s.el], f[s.wr]));
    const angular = arr => angularRate(arr, t, prep.fps);
    return {
      wrist, elbow, knee: W.map(kneeAngle), shoulderYaw, hipYaw,
      wristHeight: wrist.map((p, i) => {
        const hips = center(W[i], 23);
        return hips && p && T ? (hips.y - p.y) / T : null;
      }),
      wristSpeed: speedOf(wrist, t),
      hipRate: angular(hipYaw), shoulderRate: angular(shoulderYaw), extension: angular(elbow),
    };
  }

  function strokeEvents(prep, sig, p, lower) {
    const { t, T } = prep, { wrist, wristSpeed: speed } = sig;
    // The trough on each side of the contact peak bounds the fast swing.
    const cutoff = Math.max(.4, speed[p] * .12);
    let forward = p, end = p;
    while (forward > lower && speed[forward] > cutoff && t[p] - t[forward] < .45) forward--;
    while (end < t.length - 1 && speed[end] > cutoff && t[end] - t[p] < .5) end++;
    const finish = speed[end] != null && speed[end] <= cutoff ? end : null;
    const forwardStart = speed[forward] != null && speed[forward] <= cutoff ? forward : null;
    let ready = null, backswingStart = null, recovered = null;
    if (forwardStart != null) {
      // Search back through the preparation, stopping at the first rest.
      let i = forward;
      while (i > lower && speed[i] != null && speed[i] <= Math.max(.45, cutoff) && t[forward] - t[i] < .14) i--;
      while (i > lower && speed[i] > .4 && t[forward] - t[i] < .65) i--;
      if (speed[i] != null && speed[i] <= .45 && distance(wrist[i], wrist[forward]) > .06) {
        backswingStart = i;
        ready = i;
      } else {
        // A stationary loaded arm gives a return target but no timed backswing.
        ready = forward;
        while (ready > lower && speed[ready - 1] != null && speed[ready - 1] < .4 && t[forward] - t[ready] < .15) ready--;
      }
    }
    if (finish != null && ready != null && T) {
      for (let i = finish + 1; i < t.length && t[i] - t[p] <= 1.5; i++) {
        if (speed[i] == null) break;
        if (speed[i] > speed[p] * .8 && distance(wrist[i], wrist[ready]) > distance(wrist[i - 1], wrist[ready])) break;
        if (speed[i] <= .85 && distance(wrist[i], wrist[ready]) <= .36 * T) {
          recovered = i;
          break;
        }
      }
    }
    return { ready, backswingStart, forwardStart, contact: p, finish, recovered };
  }

  function chainPeaks(prep, sig, events) {
    const { t } = prep, { forwardStart, contact, finish } = events;
    // Include the lead-in before visible hand acceleration. Ignore tiny
    // angular peaks on a static joint instead of timing tracking jitter.
    const first = idxAt(t, t[forwardStart ?? contact] - (forwardStart == null ? .3 : .12));
    const last = finish ?? idxAt(t, t[contact] + .2);
    function peak(rate, threshold, absolute) {
      let best = threshold, index = null;
      for (let i = first; i <= last; i++) {
        const v = absolute ? Math.abs(rate[i]) : rate[i];
        if (v > best) { best = v; index = i; }
      }
      return index == null ? null : t[index];
    }
    const hip = peak(sig.hipRate, 35, true), shoulder = peak(sig.shoulderRate, 45, true);
    const elbow = peak(sig.extension, 30, false), wrist = t[contact];
    const lag = (a, b) => a == null || b == null ? null : Math.round(1000 * (b - a));
    const hipToShoulder = lag(hip, shoulder), shoulderToWrist = lag(shoulder, wrist);
    const lagsMs = { hipToShoulder, shoulderToWrist };
    const lags = [hipToShoulder, shoulderToWrist];
    const order = lags.some(v => v == null) ? null : lags.some(v => v <= -20) ? 'arm-first'
      : lags.every(v => v >= 20 && v <= 150) ? 'proximal-to-distal' : 'simultaneous';
    return { hip, shoulder, elbow, wrist, lagsMs, order };
  }

  const GRID = Array.from({ length: 51 }, (_, i) => (i - 25) / 25);
  const relative = (a, b) => finite(a) && finite(b) ? a - b : null;
  function strokeData(prep, sig, events, values) {
    const { t } = prep;
    const { ready, backswingStart, forwardStart, contact, finish, recovered } = events;
    const time = i => i == null ? null : t[i];
    const phases = Object.fromEntries(Object.entries(events).map(([k, i]) => [k, time(i)]));
    const keyframes = { backswing: time(forwardStart), contact: time(contact), finish: time(finish) };
    const start = backswingStart ?? ready ?? forwardStart;
    const angles = {};
    for (const [k, i] of Object.entries({ backswing: forwardStart, contact, finish })) {
      angles[k] = {
        elbow: sig.elbow[i] ?? null, knee: sig.knee[i] ?? null,
        shoulderTurnFromStart: relative(sig.shoulderYaw[i], sig.shoulderYaw[start]),
        hipTurnFromStart: relative(sig.hipYaw[i], sig.hipYaw[start]),
      };
    }
    values.tempo = backswingStart != null && forwardStart < contact
      ? (t[forwardStart] - t[backswingStart]) / (t[contact] - t[forwardStart]) : null;
    values.recovery = relative(time(recovered), time(contact));
    const curves = contact == null ? null : { t: GRID.slice() };
    if (curves) {
      // Fixed landmarks at -1 (start), -.4 (loaded), 0 (contact), +1 (finish).
      // Interpolate by timestamp, since frame spacing can be irregular.
      const segments = [[start, forwardStart], [forwardStart, contact], [contact, finish]];
      for (const id of Object.keys(CURVES)) {
        const arr = sig[id], origin = id.endsWith('Yaw') ? arr[start] : 0;
        curves[id] = GRID.map(x => {
          if (x === 0) return relative(arr[contact], origin);
          const [l, r] = segments[x < -.4 ? 0 : x < 0 ? 1 : 2];
          if (l == null || r == null) return null;
          const u = x < -.4 ? (x + 1) / .6 : x < 0 ? (x + .4) / .4 : x;
          const at = t[l] + u * (t[r] - t[l]);
          const i = idxAt(t, at), j = at < t[i] ? i - 1 : i + 1;
          if (Math.abs(at - t[i]) < 1e-8) return relative(arr[i], origin);
          if (!finite(arr[i]) || !finite(arr[j]) || Math.abs(t[j] - t[i]) > .15) return null;
          return relative(arr[i] + (arr[j] - arr[i]) * (at - t[i]) / (t[j] - t[i]), origin);
        });
      }
    }
    return { phases, keyframes, angles, curves };
  }

  function statuses(values, defs) {
    return Object.fromEntries(Object.keys(values).map(k => [k, grade(values[k], defs[k].good, defs[k].warn)]));
  }

  // ---------- forehand ----------
  function forehandDefs(style) {
    const topspin = style !== 'drive';
    return {
      ...RHYTHM,
      sequencing: { label: 'Hip–shoulder–hand sequence', unit: '/ 2', digits: 0, target: '2 (hips first)', good: [2, 2], warn: [1, 2], priority: 2, tip: () => TIPS.sequencing, note: '0 = reversed order, 1 = peaks clustered or widely spaced, 2 = hips then shoulders then wrist.' },
      weightTransfer: { label: 'Hip shift toward front foot', unit: '× torso', digits: 2, target: '≥ 0.08', good: [.08, Infinity], warn: [-.05, .08], priority: 6, tip: () => TIPS.weightTransfer, note: 'Image movement toward the non-playing foot, a proxy for weight transfer.' },
      freeArm: { label: 'Free hand up and forward', unit: '%', digits: 0, target: '≥ 65%', good: [65, 100], warn: [0, 65], priority: 6, info: true, tip: () => TIPS.freeArm },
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

  function hipShift(prep, s, from, to) {
    if (from == null || to == null || !prep.T2) return null;
    const f = prep.P[from], a = center(f, 23), b = center(prep.P[to], 23);
    if (!a || !b || !f[27] || !f[28]) return null;
    const span = f[27].x - f[28].x;
    if (Math.abs(span) < .15 * prep.T2) return null;
    return (b.x - a.x) * Math.sign(span) * (s.sh === 12 ? 1 : -1) / prep.T2;
  }

  function freeHand(prep, s, from, to) {
    let up = 0, count = 0;
    for (let i = from; i <= to; i++) {
      const f = prep.W[i], hand = f[s.fwr], hips = center(f, 23), chest = center(f, 11);
      if (!hand || !hips || !chest || !prep.T) continue;
      const axis = sub(f[11], f[12]), reach = sub(hand, chest);
      // Perpendicular to the player's shoulder line in the ground plane.
      const forward = (reach.x * axis.z - reach.z * axis.x) / (Math.hypot(axis.x, axis.z) || 1);
      if (hand.y < hips.y - .18 * prep.T && forward > 0) up++;
      count++;
    }
    return count ? 100 * up / count : null;
  }

  function analyzeForehand(prep, opts) {
    const s = sides(opts.hand), { t, W, S, T } = prep;
    const sig = signals(prep, s), spd = sig.wristSpeed;
    const lat = W.map(f => {
      const chest = center(f, 11);
      if (!chest || !f[s.wr] || !S) return null;
      const ax = sub(f[s.sh], f[s.fsh]);
      return dot(sub(f[s.wr], chest), ax) / ((len(ax) || 1) * S);
    });
    const hWr = sig.wrist.map(height);
    const thr = Math.max(1.2, .45 * (spd[argmax(spd, 0, spd.length - 1)] ?? 0));
    const peaks = findPeaks(spd, t, thr, .6);
    const defs = forehandDefs(opts.style);
    const items = [], markers = [];
    let skipped = 0;
    for (const p of peaks) {
      const lower = idxAt(t, Math.max(t[p] - .95, items.at(-1)?.tEnd ?? t[0]));
      const events = strokeEvents(prep, sig, p, lower);
      const iB = events.forwardStart ?? argmax(lat, lower, p);
      const iF = events.finish ?? argmax(hWr, p, idxAt(t, t[p] + .5));
      // Outward returns can be as fast as the next stroke.
      if (iB == null || lat[iB] < .35 || (lat[p + 1] > lat[p - 1] && hWr[p + 1] < hWr[p - 1])) {
        skipped++;
        markers.push({ t: t[p], label: 'other', kind: 'skip' });
        continue;
      }
      const iLow = argmin(hWr, Math.max(lower, idxAt(t, t[iB] - .2)), p);
      const chain = chainPeaks(prep, sig, events);
      const values = {
        elbow: sig.elbow[p],
        knee: sig.knee[argmin(sig.knee, iB, p)] ?? null,
        shoulderTurn: range(sig.shoulderYaw, iB, iF),
        hipTurn: range(sig.hipYaw, iB, iF),
        lowHigh: T && iLow != null ? (hWr[iF] - hWr[iLow]) / T : null,
        finish: T && W[iF][s.sh] ? (hWr[iF] - height(W[iF][s.sh])) / T : null,
        across: lat[argmin(lat, p, iF)] ?? null,
        speed: spd[p],
        sequencing: { 'arm-first': 0, simultaneous: 1, 'proximal-to-distal': 2 }[chain.order] ?? null,
        weightTransfer: hipShift(prep, s, events.forwardStart, events.finish),
        freeArm: freeHand(prep, s, iB, iF),
      };
      const data = strokeData(prep, sig, events, values);
      const num = items.length + 1;
      items.push({ num, t: t[p], tStart: data.phases.backswingStart ?? t[iB], tEnd: t[iF], values, statuses: statuses(values, defs), chain, ...data });
      markers.push({ t: t[p], label: '#' + num, kind: 'hit' });
    }
    if (!items.length) {
      return { ok: false, mode: 'forehand', reason: peaks.length ? 'Swings were found, but none looked like a forehand (' + skipped + ' skipped). Check that you chose the right playing hand.' : 'No fast swings were found. Make sure the clip shows full-speed forehands, and that your playing arm is visible.', series: { t, y: spd, label: 'Wrist speed', unit: 'm/s', thr }, markers };
    }
    const metrics = aggregate(defs, items);
    for (const m of metrics) m.priority = defs[m.id].priority;
    if (items.length >= 3) {
      const cv = std(items.map((i) => i.values.speed)) / median(items.map((i) => i.values.speed));
      const es = std(items.map((i) => i.values.elbow));
      const c = Math.max(cv * 100, es);
      metrics.push(pack('consistency', { label: 'Stroke-to-stroke variation', unit: 'pts', digits: 0, target: '≤ 15', good: [0, 15], warn: [15, 25], tip: () => TIPS.inconsistent, note: 'The larger of: % variation in speed, or degrees of spread in elbow angle' }, c, { priority: 5 }));
    }
    return finish('forehand', metrics, items, { countLabel: items.length + ' forehand' + (items.length > 1 ? 's' : '') + (skipped ? ' (' + skipped + ' other swing' + (skipped > 1 ? 's' : '') + ' skipped)' : ''), series: { t, y: spd, label: 'Playing-wrist speed', unit: 'm/s', thr }, markers }, prep, s);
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
    const hip2 = P.map(f => center(f, 23));
    const hipSpd = speedOf(hip2, t).map(v => v != null && T2 ? v / T2 : null);
    const wrSpd = speedOf(W.map(f => f[s.wr]), t);
    const moving = hipSpd.map(v => v > .8);
    const still = moving.map((m, i) => !m && hipSpd[i] != null && wrSpd[i] != null && wrSpd[i] < 1);
    const pick = (arr, mask) => arr.filter((v, i) => mask[i] && finite(v));
    const useMask = still.filter(Boolean).length >= 10 ? still : moving.map(() => true);
    const width = W.map(f => S && f[27] && f[28] ? distance(f[27], f[28]) / S : null);
    const lean = W.map(f => {
      const d = torso(f);
      return d ? Math.acos(Math.max(-1, Math.min(1, (center(f, 23).y - center(f, 11).y) / d))) * DEG : null;
    });
    const balance = W.map(f => {
      const a = center(f, 27), h = center(f, 23);
      return a && h && S ? Math.hypot(a.x - h.x, a.z - h.z) / S : null;
    });
    const balls = pick(W.map(f => {
      if (![29, 30, 31, 32].every(j => f[j])) return null;
      return f[31].y - f[29].y > .015 || f[32].y - f[30].y > .015 ? 1 : 0;
    }), useMask);
    const values = {
      width: median(pick(width, useMask)),
      knee: median(pick(knees, useMask)),
      lean: median(pick(lean, useMask)),
      balance: median(pick(balance, useMask)),
      balls: balls.length ? 100 * balls.reduce((a, b) => a + b, 0) / balls.length : null,
    };
    const nMove = moving.filter(Boolean).length, nStill = still.filter(Boolean).length;
    if (nMove >= 8 && nStill >= 8) values.moveKnee = relative(median(pick(knees, moving)), median(pick(knees, still)));
    const metrics = [];
    for (const id of Object.keys(STANCE_DEFS)) if (id in values) { const m = pack(id, STANCE_DEFS[id], values[id]); m.priority = STANCE_DEFS[id].priority; metrics.push(m); }
    // movement bursts as markers
    const markers = [];
    let inMove = false;
    for (let i = 0; i < n; i++) {
      if (moving[i] && !inMove) { markers.push({ t: t[i], label: 'move', kind: 'move' }); inMove = true; }
      else if (!moving[i]) inMove = false;
    }
    return finish('stance', metrics, [], { countLabel: Math.round(prep.quality.duration) + ' s analysed, ' + Math.round((100 * nMove) / n) + '% of it moving', series: { t, y: knees, label: 'Knee angle', unit: '°', band: [125, 155] }, markers }, prep, s);
  }

  // ---------- serve ----------
  const SERVE_DEFS = {
    ...RHYTHM,
    recovery: { ...RHYTHM.recovery, target: '≤ 0.80 s', good: [0, .800001], warn: [0, 1.050001] },
    toss: { label: 'Toss height (estimated)', unit: 'cm', digits: 0, target: '≥ 16 cm (legal minimum)', good: [18, 400], warn: [13, 18], priority: 1, tip: () => TIPS.lowToss, note: 'Estimated from upward hand speed at release. The ball itself is not tracked, so the warning band spans 13–18 cm.' },
    still: { label: 'Hand still before toss', unit: 's', digits: 1, target: '≥ 0.3 s', good: [0.3, 99], warn: [0.15, 0.3], priority: 2, tip: () => TIPS.notStill },
    vertical: { label: 'Toss verticality', unit: '%', digits: 0, target: '≥ 85%', good: [85, 100], warn: [70, 85], priority: 3, tip: () => TIPS.angledToss },
    timing: { label: 'Contact after toss peak', unit: 's', digits: 2, target: '≥ 0 s (ball falling)', good: [0, 9], warn: [-0.06, 0], priority: 1, tip: () => TIPS.hitRising, note: 'Negative means contact came before the estimated top of the toss' },
    freeArm: { label: 'Free hand at contact', unit: 'cm vs shoulder', digits: 0, target: 'below shoulder', good: [-999, 0], warn: [0, 10], priority: 2, tip: () => TIPS.freeArmUp },
    knee: { label: 'Knee bend at contact', unit: '°', digits: 0, target: '≤ 160°', good: [0, 160], warn: [160, 170], priority: 4, tip: () => TIPS.serveUpright },
  };

  function analyzeServe(prep, opts) {
    const s = sides(opts.hand), { t, W } = prep;
    const fw = W.map((f) => f[s.fwr]);
    const up = upVelOf(fw, t), fSpd = speedOf(fw, t);
    const sig = signals(prep, s), pSpd = sig.wristSpeed;
    const tosses = findPeaks(up, t, 0.9, 1.5);
    const items = [], markers = [];
    for (const k of tosses) {
      let iS = k; while (iS > 0 && up[iS - 1] > 0.1) iS--;
      let iE = k; while (iE < prep.n - 1 && up[iE + 1] > 0.1) iE++;
      let iStill = iS; while (iStill > 0 && fSpd[iStill - 1] != null && fSpd[iStill - 1] < 0.3) iStill--;
      const v = up[k];
      const apexT = t[k] + v / G;
      const c0 = k + 1, c1 = idxAt(t, t[k] + 1.6);
      const values = {
        toss: ((v * v) / (2 * G)) * 100,
        still: t[iS] - t[iStill],
        vertical: (() => { const d = sub(fw[iE], fw[iS]); return (100 * Math.max(0, -d.y)) / (len(d) || 1); })(),
      };
      let events = { ready: null, backswingStart: null, forwardStart: null, contact: null, finish: null, recovered: null };
      if (c1 > c0) {
        const ic = argmax(pSpd, c0, c1);
        if (pSpd[ic] > 1.0) {
          events = strokeEvents(prep, sig, ic, iStill);
          values.timing = t[ic] - apexT;
          values.freeArm = W[ic][s.fwr] && W[ic][s.fsh] ? (height(W[ic][s.fwr]) - height(W[ic][s.fsh])) * 100 : null;
          values.knee = kneeAngle(W[ic]);
        }
      }
      const num = items.length + 1;
      const data = strokeData(prep, sig, events, values), tc = data.phases.contact;
      items.push({ num, t: tc ?? t[k], tStart: t[iStill], tEnd: data.phases.finish ?? tc ?? t[iE], values, statuses: statuses(values, SERVE_DEFS), ...data });
      markers.push({ t: t[k], label: 'toss ' + num, kind: 'toss' });
      if (tc) markers.push({ t: tc, label: 'hit ' + num, kind: 'hit' });
    }
    if (!items.length) return { ok: false, mode: 'serve', reason: 'No ball toss was found. Make sure your free hand is visible and that you chose the right playing hand.', series: { t, y: up, label: 'Free-hand upward speed', unit: 'm/s', thr: 0.9 }, markers };
    const metrics = aggregate(SERVE_DEFS, items);
    for (const m of metrics) m.priority = SERVE_DEFS[m.id].priority;
    return finish('serve', metrics, items, { countLabel: items.length + ' serve' + (items.length > 1 ? 's' : ''), series: { t, y: up, label: 'Free-hand upward speed', unit: 'm/s', thr: 0.9 }, markers }, prep, s);
  }

  // Typical meaningful differences for scaling unlike units. These are
  // coaching tolerances, not percentiles or a trained similarity model.
  const CURVES = {
    elbow: ['Elbow angle', '°', 20, 'Your elbow is', 'straighter', 'more bent'],
    knee: ['Knee angle', '°', 15, 'Your knees are', 'straighter', 'more bent'],
    shoulderYaw: ['Shoulder turn', '°', 25, 'Your shoulders turn', 'further', 'less'],
    hipYaw: ['Hip turn', '°', 15, 'Your hips turn', 'further', 'less'],
    wristHeight: ['Wrist height', '× torso', .2, 'Your wrist is', 'higher', 'lower'],
    wristSpeed: ['Wrist speed', 'm/s', 1.5, 'Your wrist moves', 'faster', 'slower'],
  };
  function compareStrokes(userItems, refItems, opts = {}) {
    const curves = [];
    const traces = items => items.map(item => item.curves).filter(Boolean);
    const users = traces(userItems), refs = traces(refItems);
    const phases = ['backswing', 'forward', 'follow-through'];
    const when = ['during the backswing', 'on the way to contact', 'during the follow-through'];
    for (const [id, [label, unit, scale, subject, more, less]] of Object.entries(CURVES)) {
      const typical = list => GRID.map((_, i) => median(list.map(c => c[id]?.[i])));
      const user = typical(users), ref = typical(refs);
      const sums = [0, 0, 0], counts = [0, 0, 0], signed = [0, 0, 0];
      for (let i = 0; i < GRID.length; i++) {
        const d = relative(user[i], ref[i]);
        if (d == null) continue;
        const k = GRID[i] < -.4 ? 0 : GRID[i] <= 0 ? 1 : 2;
        sums[k] += Math.abs(d);
        // A larger negative backswing angle means more turn, not less.
        signed[k] += id.endsWith('Yaw') ? Math.abs(user[i]) - Math.abs(ref[i]) : d;
        counts[k]++;
      }
      const n = counts.reduce((a, b) => a + b);
      if (n < GRID.length / 2) continue;
      const meanDiff = sums.reduce((a, b) => a + b) / n;
      const worst = argmax(sums.map((v, i) => counts[i] ? v / counts[i] : null), 0, 2);
      const delta = signed[worst] / counts[worst];
      const digits = unit === '°' ? 0 : unit === 'm/s' ? 1 : 2;
      const amount = Math.abs(delta).toFixed(digits) + (unit === '°' ? '' : ' ') + unit;
      const tip = Math.abs(delta) >= scale * .1
        ? subject + ' about ' + amount + ' ' + (delta > 0 ? more : less) + ' than the reference ' + when[worst] + '.'
        : meanDiff >= scale * .1 ? label + ' follows a different path ' + when[worst] + '.'
        : label + ' closely matches the reference.';
      curves.push({ id, label, unit, user, ref, meanDiff, worstPhase: phases[worst], tip });
    }
    const error = c => c.meanDiff / CURVES[c.id][2];
    curves.sort((a, b) => error(b) - error(a));
    const similarity = curves.length ? Math.round(100 * Math.exp(-curves.reduce((a, c) => a + error(c), 0) / curves.length)) : 0;
    const summary = curves.filter(c => error(c) >= .1).slice(0, 3).map(c => c.tip);
    return { similarity, curves, summary, t: GRID.slice() };
  }

  function analyze(frames, opts) {
    opts = Object.assign({ mode: 'forehand', hand: 'right', style: 'topspin', aspect: 16 / 9 }, opts);
    const prep = prepare(frames, opts.aspect);
    if (!prep.ok) return { ok: false, mode: opts.mode, reason: prep.reason };
    const fn = opts.mode === 'serve' ? analyzeServe : opts.mode === 'stance' ? analyzeStance : analyzeForehand;
    const r = fn(prep, opts);
    r.quality = prep.quality;
    r.view = prep.view;
    r.defs = opts.mode === 'serve' ? SERVE_DEFS : opts.mode === 'stance' ? STANCE_DEFS : forehandDefs(opts.style);
    return r;
  }

  return { analyze, prepare, compareStrokes, angleAt, findPeaks, yawRange, grade, TIPS };
});
