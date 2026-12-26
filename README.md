<h1 align="center">Companion Scan Quest</h1>

<p align="center"><strong>Quest 3 local world/space mapper — combines WebXR Scene Understanding with a local CV server</strong></p>

[![release](https://img.shields.io/badge/release-not%20published-757575?style=flat-square)](https://github.com/companionintelligence/CI-Spatial-Web-Meta/releases)
[![platform](https://img.shields.io/badge/platform-Quest%203%20%C2%B7%20WebXR%20%C2%B7%20Desktop%20viewer-0a6358?style=flat-square)](https://github.com/companionintelligence/CI-Spatial-Web-Meta)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-0a6358?style=flat-square)](LICENSE)
[![Discord](https://img.shields.io/badge/chat-Discord-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.com/invite/yQp9hwpzAa)

<p align="center"><a href="#quick-start">Get started</a> · <a href="README.md#architecture">Documentation</a> · <a href="https://docs.ci.computer/docs/reference/open-source-systems">Systems map</a></p>

<p align="center">
  <a href="#quick-start"><img src="https://img.shields.io/badge/Quick%20start-Quick%20start-0a6358?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Quick start" height="30"></a>
</p>

**Companion Intelligence** · Quest 3 local world/space mapper — combines **WebXR Scene Understanding** with a **local CV server** (Grounding DINO, SAM 2, Florence-2) to produce a glTF export (plus a Markdown scan report) with rich spatial metadata, re-localizable across sessions via a **persistent WebXR anchor**.

<img src="webxr-ar-ai/public/app-icon-192.png" width="44" alt="Scan Mapper icon"> Installed on a headset, as a [Quest app](docs/quest-app.md) or from the browser, it is **Scan Mapper**. [Companion-Scan's list of builds](https://github.com/companionintelligence/Companion-Scan#builds) names every Scan app.

[![Scan loaded in the desktop viewer](docs/images/viewer-scan.png)](docs/tutorial-scan-your-home.md)

📖 **New here? Follow the [step-by-step tutorial: scan your home into a 3D glTF](docs/tutorial-scan-your-home.md).**
🏛️ System design, schema, and diagrams: [architecture.md](architecture.md).
🧪 Testing on hardware? Use the [headset QA guide](docs/headset-testing.md).
🔌 Component wiring details: [docs/quest-capture-gltf.md](docs/quest-capture-gltf.md).

## User flow

```mermaid
flowchart LR
    A["Open app on Quest<br/>(status overlay)"] --> B["Enter AR<br/>grant camera"]
    B --> C{"Scene model<br/>exists?"}
    C -- no --> D["Space Setup<br/>(auto-prompted)"] --> E
    C -- yes --> E["Right A: Capture<br/>scene pins + AI detections"]
    E --> E
    E --> F["Left Y: Export<br/>.glb + .md + upload"]
    F --> G["Desktop viewer/editor<br/>/viewer.html"]
    G --> H["Edit pins → re-export<br/>GLB · JSON · report"]
```

| Step | Input | Output |
|---|---|---|
| Scan | Right **A** per view direction | Scene pins (walls/floor/furniture) + AI detections placed on real surfaces |
| Tune | Right **B** (model) · Left **X** (preview) · Trigger (display) | Model from the server registry; display modes |
| Export | Left **Y** | `companion-scan-<ts>.glb` + `.md` in Downloads, server upload |
| Edit | Desktop viewer | Pin label/confidence/position/caption edits, deletes; GLB/JSON/report re-export |
| Resume | Reload / next session | Pins restored (localStorage) and room geometry restored (IndexedDB), so an export still contains the room; persistent-anchor re-localization |


## Features

| Feature | What it provides |
|---|---|
| **WebXR room capture** | Use Quest 3 scene planes and anchors to place spatial pins. |
| **Optional remote vision** | Send frames to a local CV server for labels and detections. |
| **Portable export** | Export a GLB and Markdown scan report for desktop review. |
| **Sign in and find memory servers** | Sign in with your Companion Intelligence account, and the app finds your memory servers and their language models. Optional: scanning works without it. |

## Screenshots

<table>
  <tr>
    <td valign="top"><img src="docs/images/viewer-empty.png" alt="Desktop viewer before a scan is loaded" width="420"><p align="center">Desktop viewer before a scan is loaded</p></td>
    <td valign="top"><img src="docs/images/desktop-overlay.png" alt="Status overlay on the live site, with the Set up section" width="420"><p align="center">Status overlay, with the Set up section</p></td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/images/mobile-overlay.png" alt="Status overlay at phone width" width="240"><p align="center">Status overlay at phone width</p></td>
    <td valign="top"><img src="docs/images/xr-session.png" alt="Emulated Quest 3 session with the wrist HUD and controllers" width="420"><p align="center">Emulated Quest 3 session (IWER), with the wrist HUD</p></td>
  </tr>
</table>


## How it fits together

The headset owns tracking and pin placement; a separately hosted CV server handles optional vision, and export produces assets the desktop viewer can inspect.

```mermaid
flowchart LR
  Headset[Quest WebXR planes and anchors] --> Pins[Spatial pins]
  Camera[Optional camera frames] --> CV[Local CV server]
  CV --> Pins
  Pins --> Export[GLB and Markdown export]
  Export --> Viewer[Desktop viewer and editor]
```

## Architecture

Full diagrams (mermaid), schema reference, and coordinate conventions live in **[architecture.md](architecture.md)**.

```
Quest 3 Browser (webxr-ar-ai/)
  ├─ Pipeline A: WebXR Scene Understanding
  │    XRPlane / XRMesh → SpatialPin (MetaScene)
  │    (stable track IDs keyed on native plane/mesh identity)
  │
  ├─ Pipeline B: CV Server (network)
  │    1. snapshot viewer pose          ← frozen at frame-grab time
  │    2. CameraSource → async JPEG     ← OffscreenCanvas, off main thread
  │    3. Florence-2 / GroundingDINO / SAM2 (HTTP)
  │    4. pinhole ray per detection     ← passthrough-camera intrinsics
  │    5. SceneRaycaster                ← local raycast vs. scene geometry
  │    6. SpatialPin (CvServer)         ← hit point, or fallback distance
  │
  ├─ ScanAnchorRoot (persistent XRAnchor — scan content re-localizes)
  │    ├─ geometryRoot: SceneGeometrySnapshot (plane/mesh copies → export)
  │    └─ labelsRoot:   SpatialLabel3DRenderer (3D persistent labels)
  ├─ SpatialPinManager (unified pin store, O(1) track-id index)
  ├─ ControllerInputSystem (Quest controller buttons)
  ├─ CameraViewfinder (2D preview + BBox overlay, 30 Hz texture upload)
  ├─ WristHUD (left-wrist status panel)
  └─ GltfExporter + GltfSyncClient → POST /v1/gltf
       (exports geometryRoot only — anchor-relative, no UI meshes)

Local CV Server (cv-server/ — Docker)
  POST /v1/detect   — GroundingDINO
  POST /v1/segment  — SAM 2
  POST /v1/florence — Florence-2
  POST /v1/scans                       — local scan: keyframes + planes in, detections out (v1)
  POST /v1/scans/{scan_id}/keyframes   — more keyframes for a scan
  GET  /v1/scans/{scan_id}             — the stored scan record
  POST /v1/gltf     — Upload
  GET  /v1/health
```

### Key behaviours

- **Capture-time pose snapshot** — detection rays are cast from the head pose at the moment the camera frame was grabbed, not where the head is seconds later when the CV server responds.
- **Local scene raycast** — detections are projected onto the room geometry already captured by Scene Understanding (no per-detection XR hit-test sources, no async timeout). If nothing is hit, the pin is placed at a fallback distance along the ray — detections are never dropped.
- **Persistent anchor** — all scan content lives under a root group bound to a persistent `XRAnchor` (UUID in localStorage). Exports carry both session-world and anchor-local coordinates plus the anchor UUID.
- **Space Setup prompt** — if the session starts with no scene data, the app calls `session.initiateRoomCapture()` to launch the native Quest room-scan flow.
- **Quest tuning** — fixed foveation 1.0 and a 90 Hz target frame rate are applied on session start; canvas textures skip mipmaps; the viewfinder uploads video frames at camera rate (30 Hz) instead of render rate.

## Quick Start

### 1. Run the CV server

```bash
cd cv-server
# Download weights to cv-server/weights/ (see cv-server/README.md)
docker compose up --build
```

### 2. Run the web frontend

```bash
cd webxr-ar-ai
export NODE_AUTH_TOKEN="$(gh auth token)"   # the org's packages come from GitHub Packages (see Theme)
npm ci
npm run dev
# Starts on https://0.0.0.0:8081
# If the CV server runs on another machine:
#   CV_SERVER_URL=http://<cv-host>:8000 npm run dev
```

Sign-in and memory discovery also need the app's Worker. In a second terminal, run `npm run dev:worker` (port 8787). The Vite dev server forwards `/api/*` to it.

### 3. Open on Quest 3

Navigate to `https://<PC-IP>:8081` in the Meta Quest browser and accept the certificate.
The app requests `immersive-ar` automatically (with `plane-detection`, `mesh-detection`, and `anchors`).

> The dev-server proxies `/v1/*` to the CV server so the headset never makes
> a mixed-content (HTTPS page → HTTP API) request.

**Camera calibration:** the passthrough camera's horizontal FOV defaults to 80°. Calibrate it once per headset: set **Camera FOV** on the overlay and Save. The value is kept in that browser's localStorage and applies to the next capture. A `?hfov=<degrees>` URL parameter still overrides it for one-off tests. If pins land short of / past object edges consistently, adjust this value.

### Or install the Quest app

The same site is also packaged as an app for Meta Horizon OS, which opens straight into AR. It is
built with Meta's Bubblewrap from [`quest/`](quest/) by the manual
[Quest app workflow](.github/workflows/quest-app.yml). Sideloading, signing and the remaining
release steps are in [docs/quest-app.md](docs/quest-app.md).

## Run the local server (room mapping, v1)

A Quest 3 captures the room, and a server on your own network runs the vision. Nothing
goes to a cloud API. The headset sends a keyframe (one JPEG, its pose, and the camera
intrinsics) and the room's planes to `POST /v1/scans`, and gets back labelled boxes that
it places in the room. The data contract is in [docs/data-contract.md](docs/data-contract.md).

The server runs anywhere, with the **stub detector** by default: it needs no GPU and no
model weights, and it returns deterministic placeholder boxes marked `"detector": "stub"`.
The real detector is GroundingDINO, selected with a setting. Nothing in the test suite
needs it.

```bash
cd cv-server
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
CV_DETECTOR=stub python serve.py          # listens on 127.0.0.1:8000
```

The API needs a token on every `/v1` request. Set `CV_API_TOKEN` (at least 24 characters),
or let the server create one in `cv-server/data/api-token` on its first start (mode `0600`).
The server never prints it. Read it from that file when you need it:

```bash
curl -H "Authorization: Bearer $(cat cv-server/data/api-token)" http://127.0.0.1:8000/v1/health
curl http://127.0.0.1:8000/healthz         # liveness only, no token, reveals nothing
```

The server listens on `127.0.0.1` unless you set `CV_HOST`. The headset never reaches it
directly: the web app's dev server proxies `/v1` to it, so the port stays on this machine.

Then start the web app. Its dev server proxies `/v1/*` to the server on `localhost:8000`,
so the headset talks to the page's own origin, which avoids the browser's mixed-content block:

```bash
cd webxr-ar-ai
npm ci                 # needs NODE_AUTH_TOKEN; see Theme
npm run dev            # https://<PC-IP>:8081, the address the Quest opens
```

Point the proxy elsewhere with `CV_SERVER_URL=http://<server-ip>:8000 npm run dev`.
Open the app once with the token in the link, `https://<PC-IP>:8081/?token=<token>`. The app
keeps the token for that origin, then removes it from the address bar.

**Real detector (GroundingDINO, on a GPU machine).** Install `torch` and `groundingdino-py`,
put `groundingdino_swint_ogc.pth` in place, and run:

```bash
CV_DETECTOR=groundingdino GDINO_WEIGHTS=/path/to/groundingdino_swint_ogc.pth python serve.py
```

Or with Docker, see [cv-server/README.md](cv-server/README.md). Without the weights or the
packages, `POST /v1/scans` answers `503` with the reason, and the headset shows it.

**Where things are kept.** `cv-server/data/scans/<scan_id>/` (`scan.json` and the keyframe
JPEGs), the glTF exports in `cv-server/data/gltf/`, and the token in `cv-server/data/api-token`,
or `CV_DATA_DIR` if set. The folder is git-ignored, because scans and the token are private.

**Find overlapping views for offline reconstruction.** On the same PC, run
the following inside the CV server environment. Use the scan ID printed by the
local server. The command reads just that scan and prints JSON, without making
a network request or writing a copy of a frame.

```bash
cd cv-server
python -m localscan.selection "$SCAN_ID"
```

The [pair selection rules](docs/data-contract.md#offline-pair-selection) leave
all manual captures intact. Each candidate names a reference and target by
their server IDs. An empty list means no usable pair was found.

**Tests** (no headset, no GPU, no torch):

```bash
python3 -m pytest cv-server/tests      # or: cd webxr-ar-ai && npm run test:cv-server
cd webxr-ar-ai && npm run test:unit
```

**Privacy, in the app.**

- The camera is **off** when a headset session starts. Nothing is captured or sent until
  someone turns it on, with the Left stick or the overlay. The microphone is never requested.
- While the camera is on, the wrist panel shows a red **REC** line, and the overlay shows a
  REC pill with the server it sends to. Turning it off, or leaving AR, stops the stream.
- Scan data goes only to a server on this network (loopback, a private address, or a `.local`
  name). The app refuses any other host before it sends anything.
- The server makes no outbound connections of its own. Keyframes need the camera consent: the
  server refuses one without it, and keeps none.
- Every `/v1` route needs the token. Cross-origin browser access is off unless
  `CORS_ALLOW_ORIGINS` lists explicit origins.
- Room setup (Space Setup) starts only from a capture press, with the camera on, in a room with
  no scene data, once per session. It is never started by itself.
- The sign-in token goes only to the memory server you choose. Checking a server asks first, and
  sends no credential to it.

## Quest 3 device checklist

The emulated tests cover the logic, but these need the headset. Work through them in order.

**Before you put the headset on**

- [ ] `curl -H "Authorization: Bearer $(cat cv-server/data/api-token)" http://127.0.0.1:8000/v1/health` answers, and `local_detector` is what you expect. A call with no token gets `401`.
- [ ] `npm run dev` is running, and the Quest and the PC are on the same Wi-Fi.
- [ ] The Quest opens `https://<PC-IP>:8081/?token=<token>` once, and you accept the certificate. The overlay's CV server line says it is online.
- [ ] Find your memory server on the overlay. It is listed as "Found ..." and nothing is contacted. Press **Check** and then **Confirm**: only then does the app contact it. Press **Use** to choose it, and only then does your sign-in go to it.

**Starting the session**

- [ ] Enter AR. **No camera permission prompt appears**, and the wrist panel says `Camera: Camera off`.
- [ ] Set the room name on the overlay (for example `Kitchen`). The wrist panel shows that room.
- [ ] If the room has no scene data yet, Space Setup starts. After it, the wrist panel's **Planes** count is above zero, and the first rows are the floor and the walls.

**Camera opt-in and the indicator**

- [ ] Press **Right A** with the camera off. The status says `Camera off · N scene pins`. The server log shows **no** `POST /v1/scans`.
- [ ] Press the **Left stick**. The browser asks for camera access once. Allow it. The wrist panel shows **REC camera · frames go to …** in red.
- [ ] The indicator stays readable at arm's length, in passthrough, in both light and dark rooms.

**A capture**

- [ ] Press **Right A** while the camera is on. The status reads `N detections · M scene pins`, within about two seconds on Wi-Fi.
- [ ] Labelled boxes appear in the room, at the surfaces the headset ray hits. With the stub they are placeholders (`chair`, `table`, `cup`) and say so in the server's `detector` field.
- [ ] Each box is about the size of its placeholder at its distance. Walk back a step and the box gets smaller, not bigger.
- [ ] The wrist panel lists the room's planes, largest first, with sizes in metres that match the room roughly.
- [ ] On the PC, `curl http://localhost:8000/v1/scans` lists the scan, and `cv-server/data/scans/<scan_id>/keyframes/kf-0001.jpg` exists. Open it: it is the view you captured.

**Turning it off**

- [ ] Press the **Left stick** again. The REC line goes, and the status says `Camera off`. Press **Right A**: no new request reaches the server.
- [ ] Turn the camera on, then leave AR (the headset's home button or the Quest app's exit). Re-enter AR: the camera is **off** again, and no permission prompt appears.

**Placement and calibration**

- [ ] If the boxes sit consistently to one side of the object, calibrate the camera FOV on the overlay (see *Connecting to a server*, and the FOV note above), then capture again.
- [ ] Pins survive a reload of the page, and the room name is still set.

**Room setup (Space Setup)**

- [ ] Enter AR with the camera off, in a room with no scene data: Space Setup does **not** start by itself.
- [ ] Turn the camera on (Left stick), then press **Right A** in a room with no scene data: Space Setup starts, and the status says to press Right A again when it is done. Nothing is sent to the server on that press.
- [ ] Complete Space Setup, then press **Right A** again: the capture is sent, with the consent (`consent.camera: true`) on the server's stored scan.

**Meta's libraries in the APK**

The APK bundles Meta's Android libraries (the `com.meta.*` artifacts Gradle resolves for the release runtime). They are used under the Meta Platform Technologies SDK License Agreement, <https://developer.oculus.com/licenses/oculussdk/>, not under this repository's licence. `quest/build.sh` writes their notices to `licences/ANDROID-LIBRARIES.txt`, and the APK keeps them under `assets/licenses/`. The build stops if Gradle lists no Meta library, or any library without a recorded licence.

- [ ] Build the APK with `quest/build.sh`, and confirm the build passes.
- [ ] Open `ANDROID-LIBRARIES.txt` from the build and confirm it lists the `com.meta.*` libraries with the Meta licence link.
- [ ] Install the APK on the Quest 3 and confirm it starts, and that `assets/licenses/` holds the notices.
- [ ] Keep the Meta licence text with any copy of the APK you share. Meta's libraries are not covered by this repository's PolyForm Noncommercial licence.

**What the tests cannot cover**

- [ ] The real detector: run `CV_DETECTOR=groundingdino` on the GPU machine and check that the chair and table boxes land on real furniture.
- [ ] The Left stick mapping: confirm that pressing it toggles the camera and nothing else changes.

## Set up: sign in and memory servers

The overlay's **Set up** section is the first-run flow. Scanning works without it.

1. **Sign in with Companion Intelligence.** Use the account you use for Companion
   Hub and Companion Memory. The app signs in through the CI Portal with OpenID
   Connect (Authorization Code with PKCE). The app is a public client, so it has no
   secret. The app's Worker exchanges the code, because the Portal does not accept
   calls from this origin. Refresh tokens never reach the browser.
2. **Find your memory servers.** Once you are signed in, the app finds the memory
   servers on your account by itself. For each one (at most three) it checks
   `/api/health` and lists its language models, and it counts the vision models.
3. **Use a server.** Tap the **Use** button on a healthy server. The choice is kept in
   this browser, and signing out forgets it.

The app calls a memory server only over `https://`, or over `http://` on a loopback
address for local development, and never with credentials, a query or a fragment in
the address. Each health check times out after five seconds. The chosen server stays
in the browser. The app does not send scan data to it yet.

Sign-in needs the CI Portal to know the app: its client `ci-meta` and the redirect
`https://meta.ci.computer/`. Until the Portal registers that client, the sign-in
button cannot complete. [docs/integration/ci-platform.md](docs/integration/ci-platform.md)
lists the owner-side changes.

## Connecting to a server

By default the app talks to whatever's at the same origin — the Vite dev
proxy locally (`/v1/*` → `cv-server`), or the deployed site's own origin in
production. Point it at any other `cv-server`/CI-Server instance one of
two ways (in-headset overlay, desktop viewer, or both — the setting is
shared via `localStorage`):

- **URL field** — the "Server" section on the desktop overlay / viewer
  sidebar. Paste a base URL and hit Save; takes effect immediately, no
  reload.
- **One-time link** — open `https://<app>/?server=https://your-host` (add
  `&token=...` too, for a server that hands out a static API key) once.
  Meant for a Quest headset, where typing a URL on the in-headset keyboard
  is painful — the app saves it and scrubs the query string.

A saved token is only ever sent to the server it was issued for. Changing the
server (in the URL field, the viewer, or through a `?server=` link) drops the
token, and a link that switches servers says so on the overlay. Only `http://`
and `https://` addresses are accepted.

Pointing at a server that isn't same-origin means the browser is making a
cross-origin request, so that server needs CORS enabled for your app's
origin — `cv-server` supports this out of the box via `CORS_ALLOW_ORIGINS`
(see `cv-server/docker-compose.yml`).

## Desktop tools

- **Status overlay** — the 2D page (desktop browser, or the Quest browser window before entering AR) shows live status: a **Set up** section for sign-in and memory servers, the link to open on the headset (with a Copy button), WebXR support, CV-server health, pin counts, camera calibration, the controller legend, and export buttons. It hides automatically while the immersive session is presenting.
- **Scene-only mode** — without a CV server, capture still places the scene pins from the headset's own room model, and the status line reads `CV server unreachable · N scene pins` as a warning. The overlay notes that scanning and GLB export still work.
- **Local export** — pressing Left **Y** in-headset (or **Download GLB** on the overlay) saves **two artifacts** to the device's Downloads folder — the `.glb` and a Markdown scan report (`.md`) — and then attempts the CV-server upload. A scan is never lost to an unreachable server.
- **Scan viewer & editor** — open `https://<PC-IP>:8081/viewer.html` on any desktop browser: load scans from the CV server's store or drop in a `.glb`. Renders the room geometry + pins (click to focus), and edits pins (label, confidence, position, caption, delete) with live floorplan recompute — re-export as GLB, JSON metadata, or Markdown report. The **Sample home** picker loads any of the 24 fixture homes as editable test data, no headset needed.

## Controller Button Map

| Button | Colour | Action |
|--------|--------|--------|
| Right **A** | 🔴 Red | **Capture** — run both pipelines, place 3D labels |
| Right **B** | 🔵 Blue | **Cycle Model** — Florence → GDino → SAM2 |
| Left **X** | 🟡 Yellow | **Preview Distance** — Near 1m → Far 3m → Off |
| Left **Y** | 🟢 Green | **Save & Export** — glTF upload to CV server |
| Left stick press | — | **Camera on / off** — off when the session starts (see *Run the local server*) |
| **Trigger** | 🟠 Orange | **Display Mode** — BBox2D → Label3D → Both |

## Wrist HUD (left controller)

```
Model:   Florence
Display: Both
Preview: Near (1m)
Pins:    12 cv · 8 scene
4 detections · 8 scene pins   ← status line (green/yellow/red); BUSY… during capture
```

## Project Structure

```
webxr-ar-ai/
├── index.html
├── viewer.html                       # Desktop scan viewer (drag & drop GLB)
├── 404.html                          # Not-found page, built by Vite on the canon tokens
├── vite.config.js
├── package.json
├── wrangler.toml                     # Cloudflare Worker: static assets on meta.ci.computer
├── public/                           # Served as-is: _headers (security headers + CSP), manifest.webmanifest, favicon.svg, 404.html; brand/ is generated
├── scripts/
│   └── sync-brand.mjs                # Copies the logo and icons from the pinned brand package, checks their hashes
├── tests/                            # unit/ (Vitest), e2e/ (Playwright), mocks/, harness/
├── src/
│   ├── main.js                       # Entry: World.create + system wiring + session lifecycle
│   ├── notfound.js                   # Not-found page script
│   ├── worker/
│   │   ├── index.js                  # Cloudflare Worker: static assets, /api (sign-in, discovery), assetlinks.json
│   │   └── rules.js                  # Redirect and memory-address rules; the Quest app's Digital Asset Links
│   ├── viewer/
│   │   ├── main.js                   # Viewer page: GLB load, pin rendering, sidebar
│   │   └── scanParser.js             # Pure extras-parsing helpers
│   ├── app/
│   │   ├── AppState.js               # Reactive singleton state (incl. status line)
│   │   ├── questApp.js               # Quest app launch: the ?source=quest-app marker and when to enter AR
│   │   └── arSession.js              # Starts the immersive-ar session from the page (Quest app, Enter AR)
│   ├── spatial/
│   │   ├── SpatialPin.js             # Pin data class
│   │   ├── SpatialPinManager.js      # Unified pin store (EventTarget)
│   │   ├── ScanAnchorRoot.js         # Persistent-anchor root for scan content
│   │   └── GeometryStore.js          # Room-geometry snapshots in IndexedDB (survive reloads)
│   ├── pipeline/
│   │   ├── PipelineA.js              # WebXR planes/meshes → pins (stable track IDs)
│   │   ├── PipelineB.js              # Camera → CV server → local raycast → pins
│   │   ├── SceneRaycaster.js         # Synchronous raycast vs. scene geometry
│   │   └── cameraCalibration.js      # Passthrough-camera FOV: ?hfov → saved on device → default
│   ├── cv/
│   │   ├── CvServerClient.js         # REST client for /v1/*
│   │   └── CaptureEncoder.js         # Async off-main-thread JPEG encoding
│   ├── rendering/
│   │   ├── CameraViewfinder.js       # Camera preview + 2D bbox overlay
│   │   ├── SpatialLabel3DRenderer.js # 3D persistent label groups (shared geo/mats)
│   │   └── FrustumRenderer.js        # Capture-ray visualisation (batched)
│   ├── input/
│   │   └── ControllerInputSystem.js  # IWSDK ECS system for buttons
│   ├── ui/
│   │   ├── ControllerMenuBuilder.js  # Coloured disc indicators on controllers
│   │   ├── WristHUD.js               # Left-wrist canvas panel (pins + status)
│   │   ├── DesktopOverlay.js         # DOM status panel for the 2D page
│   │   └── theme.js                  # Canon colours and colour scheme for CSS, canvas and three.js
│   ├── net/
│   │   ├── ServerConnection.js       # CV server URL, memory server, and the token bound to its origin
│   │   ├── PortalSession.js          # Sign in with Companion Intelligence (OIDC + PKCE) and the session
│   │   └── ftueModel.js              # First-run status: sign in, find servers, use one (pure)
│   └── export/
│       ├── SceneGeometrySnapshot.js  # Plane/mesh geometry copies; serialize/restore for IndexedDB
│       ├── GltfExporter.js           # GLTFExporter + spatial metadata extras
│       ├── GltfDownload.js           # Local .glb download (headset Downloads)
│       └── GltfSyncClient.js         # Upload GLB to /v1/gltf

cv-server/
├── Dockerfile
├── docker-compose.yml
├── main.py                           # FastAPI with /v1/* endpoints
├── requirements.txt
└── README.md

quest/                                # The Quest app (docs/quest-app.md)
├── twa-manifest.json                 # Bubblewrap project: package, immersive mode, launch URL
├── build.sh                          # Builds the APK and AAB, unsigned
├── sign.sh                           # Signs both with the release keystore and checks them
└── package.json                      # Pins Meta's Bubblewrap CLI
```

## Export format

The GLB contains the snapshotted room geometry (anchor-relative transforms) and a `companion_scan` extras block:

```jsonc
{
  "companion_scan": {
    "version": "1.1",
    "session_id": "…",
    "exported_at": "2026-06-11T…",
    "anchor_uuid": "…",            // persistent WebXR anchor (null if unsupported)
    "pins": [{
      "position":              { "x": 0, "y": 0, "z": 0 },  // session world space
      "position_anchor_local": { "x": 0, "y": 0, "z": 0 },  // survives re-localization
      "hit_type": "mesh | plane | fallback",
      "placement_confidence": 0.95,
      // … label, bbox, semantic labels, extents, SAM2 RLE mask, caption …
    }],
    "floorplan": { "bounds": { "min": {}, "max": {} } }      // fallback pins excluded
  }
}
```

## Tech Stack

| Layer | Technology |
|-------|-----------|
| AR runtime | Meta IWSDK (`@iwsdk/core`) |
| 3D engine | Three.js (bundled in IWSDK) |
| Build | Vite 6 + vite-plugin-mkcert |
| Scene Understanding | WebXR `plane-detection` + `mesh-detection` + `anchors` |
| Raycast | Local `THREE.Raycaster` vs. scene-understanding geometry |
| Camera | IWSDK `CameraSource` component |
| AI models | Florence-2, GroundingDINO, SAM 2 (Docker) — extensible via `/v1/models` registry |
| Export | Three.js `GLTFExporter` |
| Backend | FastAPI + Uvicorn (Docker) |

## Theme

The look is the Companion Intelligence canon, shared company-wide. Colours,
faces and tracking values come from `@companionintelligence/tokens` (the light
and dark sets, the status colours and the `--ci-*` surfaces) and from the
self-hosted Manrope in `@companionintelligence/fonts`, so no Google Fonts
request is needed and the strict Content-Security-Policy holds. Both are pinned
exactly in `webxr-ar-ai/package.json` and come from the org's GitHub Packages
registry, which `webxr-ar-ai/.npmrc` configures. The token is read from the
environment, never committed:

```bash
cd webxr-ar-ai
export NODE_AUTH_TOKEN="$(gh auth token)"   # needs read:packages: gh auth refresh -s read:packages
npm ci
npm run lint:canon                            # ci-lint-canon, the canon gate
```

The app never hard-codes a colour. CSS uses the canon custom properties, and
the canvas and three.js code resolves the same values through
`src/ui/theme.js`. The device's colour scheme sets the `dark` class, so the
overlay and the viewer follow it. The unit suite enforces this: a literal
colour or an off-canon face in the source fails `src/` tests.

## Testing

```bash
cd webxr-ar-ai
npm run test:unit    # Vitest unit tests
npm run test:coverage  # Vitest with v8 coverage and the thresholds in vitest.config.js
npm run test:e2e     # Playwright + IWER/@iwer/sem (emulated Quest 3) + mock CV server
npm run test:all
npm run test:cv-server   # cv-server: the v1 contract and the local scan API on the stub (no GPU, no torch)
```

On macOS builds where Playwright's bundled Chromium cannot create a WebGL context, run
`PW_CHANNEL=chrome npm run test:e2e` to use the installed Google Chrome. The first-run
tests (`tests/e2e/ftue.spec.js`) mock the Worker's `/api` routes and the Portal, so they
need no network.

The e2e suite scans **24 synthetic test homes** through the real WebXR
plane/mesh-detection path (IWER synthetic environments — the same runtime
behind Meta's immersive-web-emulator) and verifies CV-detection placement
against rendered ground truth (`test-assets/cv/`). `cv-server/eval_images.py`
scores the real models on the same frames. See
[architecture.md](architecture.md#test-architecture).

## Deploy

The frontend (`webxr-ar-ai`) deploys to Cloudflare Workers, served at
**https://meta.ci.computer**. The Worker (`src/worker/index.js`) serves the static build
and the small `/api/*` routes that sign-in and memory discovery need, because the
browser cannot make those calls itself. The hostname is a Custom Domain on the `ci.computer`
zone, and `webxr-ar-ai/wrangler.toml` holds
the route; `public/_headers` sets the security headers and the Content-Security
Policy, and `404.html` (built from the project root) is the not-found page. The `webxr.ci.computer`
route is not attached; add it back as another `[[routes]]` entry with
`custom_domain = true` if you want it too. (`cv-server`, the GPU inference
backend, isn't part of this deploy — it stays wherever it already runs;
point the deployed frontend at it as described above. Without a server the
site still works in scene-only mode.)

### Usually: Cloudflare Workers Builds

Once the repository is connected, Cloudflare builds and deploys the Worker itself whenever
`main` changes under `webxr-ar-ai/`. It creates its own deploy token, so GitHub holds no Cloudflare secrets,
and builds use Cloudflare's build minutes, not GitHub Actions. Cloudflare's GitHub app is
already installed on the organization. To connect the repository once, open
[Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages), then
`ci-webxr-meta` → **Settings** → **Builds** → **Connect** → GitHub →
`companionintelligence/CI-Spatial-Web-Meta`, branch `main`:

| Setting | Value |
| --- | --- |
| Root directory | `webxr-ar-ai` |
| Build command | `npm run build` (Workers Builds installs the dependencies from `package-lock.json` first) |
| Deploy command | `npx wrangler deploy` |
| Build variables and secrets | `NODE_AUTH_TOKEN`, as a secret: a [classic personal access token](https://github.com/settings/tokens/new?scopes=read:packages&description=Cloudflare%20build%20ci-webxr-meta) with only `read:packages` |
| API token | Cloudflare's default |
| [Build watch paths](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/) | Include `webxr-ar-ai/*`, so commits that change only docs or `quest/` do not redeploy |
| Non-production branch builds | Off |

The token is there because the install reads `@companionintelligence/fonts`, `tokens`,
`assets`, `config` and `content` from GitHub Packages (`webxr-ar-ai/.npmrc`), and GitHub's
package registry accepts only classic tokens. The packages' **Manage Actions access**
grant covers GitHub Actions, not Cloudflare's builder. The Worker's name in the dashboard
must stay `ci-webxr-meta`, the `name` in `wrangler.toml`. The optional build variables from
`.env.example` go in the same list if you want them in the build.

To deploy without a new commit, create a
[Deploy Hook](https://developers.cloudflare.com/workers/ci-cd/builds/deploy-hooks/) under
**Settings** → **Builds** and send it a POST request. If a build stops with "package.json
and package-lock.json are out of sync", the lockfile was written by a newer npm than the
build image has: set `"packageManager": "npm@<version>"` in `webxr-ar-ai/package.json`,
with the version `npm -v` prints on the machine that wrote the lockfile. After a deploy,
check that `/`, `/api/health`, `/manifest.webmanifest` and `/licenses.txt` answer.

### By hand, from your machine

```bash
cd webxr-ar-ai
gh auth refresh -s read:packages             # once, so npm ci can read the org's packages
export NODE_AUTH_TOKEN="$(gh auth token)"
npm ci
npx wrangler login                           # once per machine
npm run deploy                               # vite build && wrangler deploy
```

### From GitHub Actions

`deploy.yml` does the same from GitHub. Automatic workflow runs are gated off here for
every workflow but the spec check ([docs/CI.md](docs/CI.md)), so it runs only when started,
and it deploys only with its `deploy` input on, from `main`. With it off, the default, the
run is a dry run: it installs and builds the site, and deploys nothing.

```bash
gh workflow run deploy.yml --repo companionintelligence/CI-Spatial-Web-Meta --ref main -f deploy=true
```

It needs the first of these for any run, and the two secrets to deploy:

1. **Read access to the org's packages.** `npm ci` (in `deploy.yml` and `ci.yml`) reads the
   five packages with the run's `GITHUB_TOKEN`, which works only while each package grants
   this repository access: **Package settings** → **Manage Actions access** →
   `CI-Spatial-Web-Meta`, role **Read**. All five do. Without it `npm ci` stops with
   `403 permission_denied: read_package`.
2. **`CLOUDFLARE_API_TOKEN`**, a repository secret (Settings → Secrets and variables →
   Actions → Secrets). In the Cloudflare dashboard: Account API tokens → Create token →
   the **Edit Cloudflare Workers** template, limited to this account and the `ci.computer`
   zone. It needs Workers Scripts Edit, and Workers Routes Edit on the zone, so the
   `meta.ci.computer` custom domain can attach.
3. **`CLOUDFLARE_ACCOUNT_ID`**, a repository secret.

With `deploy` on, the workflow checks the two secrets before it installs anything, and
after the deploy it checks that `/`, `/api/health` and `/robots.txt` answer on
https://meta.ci.computer. The OAuth/default-server build variables from `.env.example`
are optional and read from **Variables** in the same repo settings tab if you want them
baked into the build.

<!-- companion-hub-readme-deep-review -->

## Runtime topology

| Service | Default local address | Role |
|---|---|---|
| CV server | `http://localhost:8000` | Image/scene processing; weights are stored under `cv-server/weights/` |
| Web frontend | `https://0.0.0.0:8081` | Browser/Quest client |
| Remote CV server | Set `CV_SERVER_URL` | Allows frontend and processing to run on separate hosts |

```mermaid
flowchart LR
  Quest[Quest 3 or desktop browser] --> Web[Spatial Web Meta frontend]
  Web --> CV[CV server and model weights]
  Web --> Export[Scene export] 
```

When the CV service is on another machine, set `CV_SERVER_URL` to a reachable host and use the HTTPS frontend route needed for camera access. The CV server's own README documents weight installation and model-specific requirements.


## License

Companion Scan Quest is free for noncommercial use under the [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0). The full text is in [LICENSE](LICENSE). For common questions, see the [License FAQ](docs/License-FAQ.md) or email support@companionintelligence.com.

Required Notice: Copyright LifeScope INC, DBA Companion Intelligence (https://ci.computer)
