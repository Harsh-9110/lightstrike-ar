# Lightstrike AR

[Play Lightstrike AR](https://lightstrike-ar.vercel.app/) by Harsh Trivedi. The game runs in a browser over HTTPS.

## Camera matches

1. Choose AR Versus and create a room. Friends scan the QR, open an invite or type the six-character code and tap Join room.
2. Give every player a bright patch matching their assigned colour. Check the preview in good light and centre a friend's patch to calibrate. Similar colours elsewhere in view can cause false positives.
3. Enable the camera on each phone. Guests tap Ready. The host chooses the rules and starts a three-minute round. Only play with consenting friends in a clear space.
4. Aim with the phone. Hold AIM for camera zoom, tap Fire or swipe along the weapon strip. The host resolves damage, shield recovery, respawns and scores. The shared timer continues while the menu is open. Keep the host page active.

Duels and free-for-all support two to eight players. Squads use four or six, with slots alternating A and B. Last standing and infection require at least three. Individual colours remain the player identifiers in teams. A 1v1 room can opt into on-device body tracking on both phones. It uses an extra download, looks for a single torso and cannot identify individuals. If tracking falls back, use your assigned colours.

## Virtual Match

Choose Virtual Match, create a room and invite friends. All 2–16 players compete individually. The host can turn on extra bots to fill up to six slots. Bots are off by default. Get 12 eliminations or lead after three minutes. Points and then fewer deaths break ties.

Move with the joystick or WASD. Use the cyan-edged barriers to break line of sight and reload with R or the reload button. They block incoming shots, radar and blast damage. Grenades bounce off the walls and can fly over them. The host runs combat and starts rematches. Keep that tab active.

Solo Arena and Play in AR keep the original drone waves. The standalone AI Match and Marker Duel have been retired. AR Versus still uses player colours.

## Compatibility

Use a recent camera-enabled browser such as Safari or Chrome. WebGL 2 enables the 3D arenas. Lite mode skips rendering the 3D weapon in AR Versus. The graphics setting can switch automatically if rendering falls behind. Test camera permissions and motion on real devices. Embedded browsers may require opening the game in the system browser.

PeerJS handles short-code discovery. WebRTC data channels carry game events. The long-code option bypasses discovery. Both paths need direct connectivity. There is no dedicated TURN relay. If joining times out try the same non-isolated Wi-Fi and a new room. Short-code guests attempt to reconnect during a round. Refresh older clients before playing together.

## Development

Serve the repository with `python3 -m http.server 8080` and open localhost. Use HTTPS for testing on a phone. No runtime server build or account is required. The page loads the checked-in minified script. After editing the source, run the tests and rebuild before deploying.

```sh
node tests.cjs
node virtual.test.cjs
node session.test.cjs
node phone.test.cjs
node background-audio.test.cjs
npx --yes terser@5.51.4 game.js -c -m -o play.js
```

The static deployment uses index.html, arena.css, play.js, three-r1.js, peer-1.5.5.js, qr.js, pose-worker.js, the icons, manifest, social image, sitemap and robots file. The on-demand pose worker loads MediaPipe Tasks Vision 0.10.14 and the lite pose model. No camera frames are transmitted by the game.

## Release checks

Phone lifecycle checks cover simulated blur, visibility loss, page hiding and freezing. These events explicitly stop and disconnect every tracked sound source, mute and disconnect output, and suspend and close the context. Cleanup continues if an individual audio operation throws. Returning focus does not resume sound. A late room start also cannot enable sound without a fresh player gesture. There is no looping HTML audio element or continuous ambience. Validate the device Home gesture, app switcher and lock screen on physical iPhone Safari and Android Chrome, including home screen installations, before treating mobile audio as verified.

The Add to Home Screen buttons show platform instructions. Android can use its install prompt when available. iPhone installation is completed through Safari's Share menu. The game is a home screen web app.

Colour hits require two matching frames and marker pixels under the crosshair. Test printed patches in varied lighting and partial cover on actual phones. Body tracking remains experimental and does not identify people.

Check camera calibration in mixed lighting, play a two-phone duel, verify damage, switch phone orientation and test a disconnection before increasing room size. Run at least one squad round. Use the browser performance tools to compare frame times with Lite mode. The read-only window.__LS.performanceAR values include the requested scan interval, smoothed scan cost in milliseconds and guest round-trip estimate. The scan interval is a scheduling target, not a guaranteed frame rate.

The previous version is preserved at [3b3560c](https://github.com/Harsh-9110/lightstrike-ar/commit/3b3560c6bb8b39a9965aca23092e433a33e9fdd5).
