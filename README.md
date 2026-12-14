# Form Coach: table tennis technique analysis

A local browser app. Film yourself (upload a clip or use the webcam) and it tracks your body with MediaPipe Pose, measures your technique, then scores it with rule-based coaching tips and drills. Nothing is uploaded. The pose model downloads once from Google's CDN.

## Run
Open `index.html` in Chrome or Edge, or serve the folder (`npx serve .`) for webcam use on stricter setups.

## Modes
| Mode | Measures |
|---|---|
| Forehand (topspin or drive) | elbow angle at contact, knee bend, shoulder and hip rotation, low-to-high path, follow-through height, finish across the body, consistency |
| Stance & footwork | stance width, knee bend, forward lean, balance over feet, heel lift, staying low while moving |
| Serve | estimated toss height (16 cm rule), still palm, toss verticality, contact while ball is falling, free arm clear, knee bend |

You can change the mode or playing hand after tracking. The app re-analyses the stored poses without re-tracking.

## Code
- `analysis.js`: pure analysis engine (UMD, no DOM). The thresholds and coaching text are here.
- `index.html`: UI, tracking loop, overlay, timeline.
- `tests/`: synthetic pose generator and `node:test` suite (`npm test`).

## Limits
The ball and bat aren't tracked, so "contact" means the moment the wrist is moving fastest. Rotation and depth come from a single camera and are approximate. The toss height is estimated from how fast the hand rises, and reads about 1–2 cm low.
