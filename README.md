# Form Coach: table tennis technique analysis

A local browser app. Film yourself (upload a clip or use the webcam) and it tracks your body with MediaPipe Pose, measures your technique, then scores it with rule-based coaching tips and drills. Nothing is uploaded. The pose model downloads once from Google's CDN.

## Run
Double-click **`Start Form Coach.cmd`**. The first time, it installs its helper (ffmpeg, about 80 MB). After that it opens the app in your browser. Keep the black window open while you use the app.

iPhone videos (HEVC/.MOV) that the browser can't play are converted automatically to H.264 MP4 by the local helper. The conversion runs on your PC, and the video isn't sent anywhere else. See `CONVERSION.md`.

Opening `index.html` directly still works for clips the browser can play, but automatic conversion needs the helper.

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
