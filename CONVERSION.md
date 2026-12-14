# Local video conversion on Windows

Double-click **Start Form Coach.cmd** with Node.js and npm installed. Keep the
console open while using the app. The launcher installs dependencies on first
use and opens the default browser at http://127.0.0.1:5179/ or the next free
port. Press Ctrl+C to stop the server.

For a manual start, run `npm.cmd install` and then `npm.cmd start`. Use
`node server.js --no-open` to skip opening the browser.

## FFmpeg installation

The project allows the install script for `ffmpeg-static` through the
`allowScripts` entry in package.json. It downloads the native executable,
so the first install needs internet access. No system FFmpeg is required.
If the package exists but its executable is missing, the launcher runs
`npm rebuild ffmpeg-static`. A global `ignore-scripts` setting can prevent
this download. Check /api/health at the printed address for `"ffmpeg":true`.

## Video handling

The browser sends the video to this PC's loopback server. Conversion needs
temporary disk space for both the original and the converted file. Uploads
are limited to 4 GiB. FFmpeg applies rotation, keeps frame timing and produces
a silent H.264 MP4 with the shorter edge capped at 720 pixels. The server
removes temporary files after transfer, failed conversion or disconnection.
Force-closing the process can leave a form-coach- folder in %TEMP%.
