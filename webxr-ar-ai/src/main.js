/**
 * Companion Scan — main entry point.
 *
 * Creates the IWSDK World in immersive-AR mode and registers all systems.
 *
 * Systems:
 *   (auto) SceneUnderstandingSystem  — registered by World.create via features.sceneUnderstanding
 *                                      (also owns the persistent XRAnchor that
 *                                      the scan root re-localizes against)
 *   (auto) CameraSystem              — registered by World.create via features.camera
 *   ControllerInputSystem            — reads Quest controller buttons
 *   CompanionScanSystem              — main orchestration, pipelines, UI
 */

import {
  World,
  SessionMode,
  ReferenceSpaceType,
  VisibilityState,
  XRPlane,
  XRMesh,
  createSystem,
} from '@iwsdk/core';

import { appState, ModelPreset }     from './app/AppState.js';
import * as connection               from './net/ServerConnection.js';
import { SpatialPin }                from './spatial/SpatialPin.js';
import { SpatialPinManager }         from './spatial/SpatialPinManager.js';
import { ScanAnchorRoot }            from './spatial/ScanAnchorRoot.js';
import { ScanStorage }               from './spatial/ScanStorage.js';
import { GeometryStore }             from './spatial/GeometryStore.js';
import { CvServerClient }            from './cv/CvServerClient.js';
import { PipelineB }                 from './pipeline/PipelineB.js';
import { runPipelineA, trackIdFor } from './pipeline/PipelineA.js';
import { collectRaycastTargets }     from './pipeline/SceneRaycaster.js';
import { CameraViewfinder }          from './rendering/CameraViewfinder.js';
import { SpatialLabel3DRenderer }    from './rendering/SpatialLabel3DRenderer.js';
import { FrustumRenderer }           from './rendering/FrustumRenderer.js';
import { ControllerInputSystem }     from './input/ControllerInputSystem.js';
import { buildControllerMenu }       from './ui/ControllerMenuBuilder.js';
import { WristHUD }                  from './ui/WristHUD.js';
import { DesktopOverlay }            from './ui/DesktopOverlay.js';
import { SceneGeometrySnapshot }     from './export/SceneGeometrySnapshot.js';
import { GltfSyncClient }            from './export/GltfSyncClient.js';
import { downloadGlb }               from './export/GltfDownload.js';
import { LocalScanClient }           from './scan/LocalScanClient.js';
import { planeRecords, planesSignature } from './scan/planes.js';
import { initColorScheme }           from './ui/theme.js';
import { finishSignIn }              from './net/PortalSession.js';
import { detectQuestApp, shouldEnterArOnLoad } from './app/questApp.js';
import { startArSession }            from './app/arSession.js';
import { roomSetupGate }             from './privacy/capturePolicy.js';
import '@companionintelligence/tokens/tokens.css';
import '@companionintelligence/fonts/manrope.css';

// Target refresh rate for the immersive session (Hz).
const TARGET_FRAME_RATE = 90;
// (Space Setup is no longer started on a timer: see roomSetupGate in capturePolicy.js.)
// when no scene data exists (ms).

// ── Bootstrap ──────────────────────────────────────────────────────────────

// Pick up `?server=`/`?token=` (quick-connect without typing on the Quest
// keyboard) and finish an OAuth redirect, before anything talks to a server.
// The canon colour set follows the device (light or dark) for the 2D overlay.
initColorScheme();

// The Quest app (this site packaged for Horizon OS, see docs/quest-app.md) opens
// with ?source=quest-app and starts AR by itself; a browser tab is offered AR.
const questApp = detectQuestApp();

const linkSettings = connection.applyUrlParams();
let signInError = null;
let signedIn = null;
try {
  signedIn = await finishSignIn({ memoryUrl: connection.getMemoryUrl() });
} catch (err) {
  signInError = err;
  console.error('[CompanionScan] Sign-in failed:', err);
}

const container = /** @type {HTMLDivElement} */ (document.getElementById('scene-container'));

const world = await World.create(container, {
  xr: {
    sessionMode:    SessionMode.ImmersiveAR,
    referenceSpace: ReferenceSpaceType.LocalFloor,
    features: {
      planeDetection: true,
      meshDetection:  true,
      anchors:        true,   // persistent anchor — scans re-localize across sessions
    },
    // In a browser tab IWSDK offers the session, which the Meta Quest Browser shows
    // as Enter AR, and offers it again whenever a session ends. The Quest app has no
    // browser bar to show it in: it starts the session itself (end of this file) and
    // from the panel's Enter AR button.
    offer: questApp ? 'none' : 'always',
  },
  features: {
    sceneUnderstanding: true,      // auto-registers SceneUnderstandingSystem + XRPlane/XRMesh
    camera:             true,      // auto-registers CameraSystem + CameraSource
    spatialUI:          true,
    locomotion:         false,
    grabbing:           false,
  },
});

// ── Shared services ────────────────────────────────────────────────────────

const pinManager  = new SpatialPinManager({ mergeByTrackId: true });
const cvClient    = new CvServerClient({
  baseUrl:       connection.getServerUrl(),
  getAuthHeader: connection.getAuthHeader,
});
// The local scan API (keyframes + planes). Read the server URL at each request, so an
// edit on the overlay applies at once. Refuses any non-local host (src/net/localOnly.js).
const localScan   = new LocalScanClient({
  getBaseUrl:    () => connection.getServerUrl(),
  getAuthHeader: connection.getAuthHeader,
});
const scanRoot    = new ScanAnchorRoot(world);
const scanStorage = new ScanStorage();
const geometryStore = new GeometryStore();

// Filled in by CompanionScanSystem.init (the system owns the snapshot store).
const scanHooks = { clearGeometry: null, resetScan: null };

function clearScan() {
  scanHooks.resetScan?.();
  appState.setScan(null);
  pinManager.clearAll();
  scanHooks.clearGeometry?.();
  scanStorage.clear();
  geometryStore.clear();
  appState.setStatus('Scan cleared', 'info');
}

// Desktop / pre-AR status panel (auto-hides while presenting)
const desktopOverlay = new DesktopOverlay({
  pinManager,
  cvClient,
  connection,
  onDownload: () => downloadGlb(scanRoot, pinManager),
  onClear:    clearScan,
  onEnterAr:  questApp ? () => startArSession(world) : null,
  onToggleCamera: () => world.getSystem(CompanionScanSystem)?.toggleCamera(),
});
desktopOverlay.init(world);
if (linkSettings.serverSet) {
  appState.setStatus(`Server set from link: ${linkSettings.serverSet}`, 'info');
}
if (signInError) appState.setStatus(signInError.message, 'error');

// Adopt the CV server's model registry when reachable (silent fallback to
// the static Florence/GDino/SAM2 cycle otherwise).
cvClient.models()
  .then(r => appState.setModels(r.models?.map(m => m.id)))
  .catch(() => {});

// Debug / test hook (used by Playwright and chrome://inspect on-device)
window.__companionScan = {
  pinManager, appState, scanRoot, scanStorage, clearScan, SpatialPin,
  geometryStore,
  localScan,
  flushGeometry: () => geometryStore.flush(),
  questApp,
  exitAr: () => world.exitXR(),
  /** Camera opt-in for this session (off by default). Returns the state now in force. */
  setCameraOn: (on) => world.getSystem(CompanionScanSystem)?.setCamera(on) ?? false,
};

// ── CompanionScanSystem ────────────────────────────────────────────────────
//
// Defines queries for XRPlane and XRMesh so Pipeline A and the local
// raycaster can iterate them, and orchestrates per-frame rendering + capture.

let _captureSeq = 0;

class CompanionScanSystem extends createSystem({
  planeEntities: { required: [XRPlane] },
  meshEntities:  { required: [XRMesh]  },
}) {
  init() {
    this._capturing = false;
    this._hudReady  = false;
    this._menuReady = false;
    this._roomSetupRequested = false;

    // ── Services ─────────────────────────────────────────────────────────
    this._pipelineB     = new PipelineB(this.world, pinManager, cvClient, localScan);
    scanHooks.resetScan = () => this._pipelineB.resetScan();
    this._cameraEntity  = this._pipelineB.initCameraEntity();   // the camera stays off until opted in
    this._planesSig     = '';
    this._planesAt      = 0;
    this._viewfinder    = new CameraViewfinder(this.world);
    this._labelRenderer = new SpatialLabel3DRenderer(this.world, pinManager, scanRoot);
    this._frustum       = new FrustumRenderer(this.world);
    this._wristHUD      = new WristHUD(this.world, pinManager);
    this._geomSnapshot  = new SceneGeometrySnapshot(scanRoot);
    this._gltfSync      = new GltfSyncClient(cvClient);
    scanHooks.clearGeometry = () => this._geomSnapshot.clear();
    window.__companionScan.geometry = this._geomSnapshot;

    this._viewfinder.init(this._cameraEntity);

    // Restore a previous scan (after the label renderer subscribes, so the
    // restored pins get their 3D labels rebuilt).
    const restored = scanStorage.restore(pinManager);
    if (restored) appState.setStatus(`Restored ${restored} pins`, 'info');

    // Restore the room geometry saved by the previous page, so an export made
    // after a reload still contains the room. The next capture replaces it.
    geometryStore.load().then(records => {
      const count = this._geomSnapshot.restore(records);
      if (count) console.log(`[CompanionScan] Restored ${count} room geometry snapshots`);
    });

    // Keep label renderer in sync with display mode
    this._labelRenderer.setDisplayMode(appState.displayMode);
    appState.subscribe((field) => {
      if (field === 'displayMode') this._labelRenderer.setDisplayMode(appState.displayMode);
    });

    // Wire controller actions (ControllerInputSystem is registered first)
    const inputSys = this.world.getSystem(ControllerInputSystem);
    if (inputSys) {
      inputSys.setHandlers({
        capture:      () => this._doCapture(),
        export:       () => this._doExport(),
        toggleCamera: () => this.toggleCamera(),
      });
    }

    // ── Session lifecycle ─────────────────────────────────────────────────
    this.renderer.xr.addEventListener('sessionstart', () => {
      this._roomSetupRequested = false;
      this._applyQuestSessionSettings();
    });

    this.renderer.xr.addEventListener('sessionend', () => {
      // The camera is opt-in per session: leaving AR turns it off, so it is not
      // restarted when the headset comes back. The viewfinder then drops its binding.
      this.setCamera(false);
      this._pipelineB.resetScan();
      this._viewfinder.unbind();
      this._hudReady  = false;
      this._menuReady = false;
      this._persistScan();
    });

    // ── WebGL context loss ────────────────────────────────────────────────
    // The pin store is the source of truth for visual state, so labels can be
    // rebuilt wholesale after a context restore.
    const canvas = this.renderer.domElement;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      console.warn('[CompanionScan] WebGL context lost');
    });
    canvas.addEventListener('webglcontextrestored', () => {
      console.warn('[CompanionScan] WebGL context restored — rebuilding labels');
      this._labelRenderer.rebuildAll();
    });
  }

  update(_delta, _time) {
    // Grip spaces / gamepads appear asynchronously after session start —
    // retry attachment each frame until they exist.
    if (this.renderer.xr.isPresenting) {
      if (!this._hudReady)  this._hudReady  = this._wristHUD.init();
      if (!this._menuReady) this._menuReady = buildControllerMenu(this.world);
    }

    this._viewfinder.update();
    this._labelRenderer.update();
    this._frustum.update();
    this._refreshPlanes();
    this._wristHUD.update();
  }

  // ── Camera opt-in and the room's planes ───────────────────────────────────

  /**
   * Turn the camera on or off for this session. The Left stick and the overlay both
   * come here. Returns the state now in force.
   * @param {boolean} on
   */
  setCamera(on) {
    const now = this._pipelineB.setCameraOn(on);
    appState.setCameraOn(now);
    if (now) {
      appState.setStatus('Camera on: frames go only to the local scan server', 'warn');
    } else {
      appState.setStatus('Camera off', 'info');
    }
    return now;
  }

  /** The Left stick: flip the camera on or off. */
  toggleCamera() {
    return this.setCamera(!appState.cameraOn);
  }

  /**
   * The room's planes, refreshed about once a second. The list only changes the
   * headset and the overlay when a plane appears, moves or resizes.
   * @param {boolean} [force]
   * @returns {Array<object>} the current contract Plane records
   */
  _refreshPlanes(force = false) {
    const now = Date.now();
    if (!force && now - this._planesAt < 1000) return appState.planes;
    this._planesAt = now;
    const records = planeRecords(this.queries.planeEntities.entities, {
      readPlane: (entity) => entity.getValue(XRPlane, '_plane'),
      trackIdFor: (plane) => trackIdFor(plane, 'plane'),
    });
    const signature = planesSignature(records);
    if (signature !== this._planesSig) {
      this._planesSig = signature;
      appState.setPlanes(records);
    }
    return records;
  }

  // ── Quest session tuning ──────────────────────────────────────────────────

  _applyQuestSessionSettings() {
    // Fixed foveated rendering — content is line/label heavy near screen
    // center, so peripheral resolution loss is essentially free.
    try { this.renderer.xr.setFoveation(1.0); } catch { /* not supported */ }

    const session = this.renderer.xr.getSession();
    if (session?.supportedFrameRates && session.updateTargetFrameRate) {
      const rates = session.supportedFrameRates;
      if (rates.includes(TARGET_FRAME_RATE)) {
        session.updateTargetFrameRate(TARGET_FRAME_RATE).catch(() => {});
      }
    }
  }

  /**
   * Space Setup, the headset's own room scan, runs only when the user asks for it: a
   * capture press, with the camera opted in, in a room with no scene data yet. Room
   * capture can invalidate existing spatial anchors, which is why it is never started
   * by itself. The press that starts it captures nothing; the next press does.
   * @returns {boolean} true when this press started Space Setup
   */
  _maybeStartRoomSetup() {
    const session = this.renderer.xr.getSession();
    const hasSceneData =
      this.queries.planeEntities.entities.size > 0 ||
      this.queries.meshEntities.entities.size > 0;
    const gate = roomSetupGate({
      cameraOn: appState.cameraOn,
      hasSceneData,
      alreadyRequested: this._roomSetupRequested,
      sessionCanScanRoom: typeof session?.initiateRoomCapture === 'function',
    });
    if (!gate.allowed) return false;

    this._roomSetupRequested = true;
    appState.setStatus(gate.text, 'info');
    session.initiateRoomCapture().catch((err) => {
      this._roomSetupRequested = false;
      appState.setStatus(`Room setup did not start: ${err?.message ?? err}`, 'warn');
    });
    return true;
  }

  // ── Capture ───────────────────────────────────────────────────────────────

  /** Save the pins and the room geometry, so a reload keeps the whole scan. */
  _persistScan() {
    scanStorage.save(pinManager, scanRoot);
    geometryStore.save(this._geomSnapshot.serialize());
  }

  async _doCapture() {
    if (this._capturing || appState.isBusy) return;
    if (this.world.visibilityState.value !== VisibilityState.Visible) return;
    if (this._maybeStartRoomSetup()) return;
    this._capturing = true;
    appState.setBusy(true);

    const captureId = `cap-${++_captureSeq}`;

    try {
      const planeEntities = this.queries.planeEntities.entities;
      const meshEntities  = this.queries.meshEntities.entities;

      // Snapshot scene geometry into the anchored export subtree
      this._geomSnapshot.snapshot(planeEntities, meshEntities);

      // Pipeline A — XR Scene Understanding planes + meshes
      runPipelineA(planeEntities, meshEntities, pinManager, captureId, appState.captureSessionId);

      // Pipeline B — camera (only if opted in) → local scan / CV server → local raycast
      const planes  = this._refreshPlanes(true);
      const targets = collectRaycastTargets(planeEntities, meshEntities);
      const { pins, rays, error, skipped } = await this._pipelineB.capture(captureId, targets, { planes });

      // Frustum visualisation (rays already originate from the capture pose)
      if (appState.previewDistance > 0 && rays.length) {
        this._frustum.draw(rays, appState.previewDistance);
      }

      // 2D overlay
      const overlayPins = pinManager
        .bySource('CvServer')
        .filter(p => p.captureId === captureId);
      this._viewfinder.setOverlayData(overlayPins);

      const scenePins = pinManager
        .bySource('MetaScene')
        .filter(p => p.captureId === captureId).length;
      if (skipped === 'camera-off') {
        // Off means nothing was read or sent: the scene pins are a partial result.
        appState.setStatus(`Camera off · ${scenePins} scene pins`, 'warn');
      } else if (error) {
        // Scene pins are placed without the CV server, so a CV failure is a
        // partial result (warning), not a failed capture.
        appState.setStatus(`${error} · ${scenePins} scene pins`, 'warn');
      } else {
        const scan = this._pipelineB.lastScan;
        if (appState.modelPreset === ModelPreset.Local && scan?.scanId) {
          appState.setScan({ id: scan.scanId, detections: pins.length });
        }
        appState.setStatus(`${pins.length} detections · ${scenePins} scene pins`, 'ok');
      }

    } catch (err) {
      console.error('[CompanionScan] Capture failed:', err);
      appState.setStatus(`Capture failed: ${err?.message ?? err}`, 'error');
    } finally {
      this._persistScan();
      appState.setBusy(false);
      this._capturing = false;
    }
  }

  // ── Export ────────────────────────────────────────────────────────────────

  async _doExport() {
    if (appState.isBusy) return;
    appState.setBusy(true);

    // Local download always works (Quest saves to the Downloads folder),
    // so a scan is never lost to an unreachable CV server.
    let filename = null;
    try {
      filename = await downloadGlb(scanRoot, pinManager);
    } catch (err) {
      console.error('[CompanionScan] Local export failed:', err);
    }

    try {
      const result = await this._gltfSync.sync(scanRoot, pinManager);
      appState.setStatus(`Exported ${result.path ?? filename ?? 'scan'}`, 'ok');
    } catch (err) {
      console.error('[CompanionScan] Upload failed:', err);
      appState.setStatus(
        filename ? `Saved ${filename} · upload failed` : `Export failed: ${err?.message ?? err}`,
        filename ? 'warn' : 'error',
      );
    } finally {
      appState.setBusy(false);
    }
  }
}

// ── Register custom systems ────────────────────────────────────────────────

world
  .registerSystem(ControllerInputSystem)
  .registerSystem(CompanionScanSystem);

// Debug hook completion: trigger a capture programmatically (Playwright /
// on-device console) exactly as the controller button would, and drive the
// detection-placement path directly with synthetic detections.
window.__companionScan.runCapture = () =>
  world.getSystem(CompanionScanSystem)?._doCapture();
window.__companionScan.placeDetections = (captureId, detections) => {
  const sys = world.getSystem(CompanionScanSystem);
  if (!sys) return { pins: [], rays: [] };
  const targets = collectRaycastTargets(
    sys.queries.planeEntities.entities,
    sys.queries.meshEntities.entities,
  );
  sys._pipelineB.snapshotPose();
  return sys._pipelineB.placeDetections(captureId, detections, targets);
};

// ── Quest app: straight into AR ────────────────────────────────────────────
//
// An immersive Horizon OS app requests its session as soon as the page is ready;
// the launch tap is the user activation. Everything above is registered first, so
// the systems see the session start. If the request is refused, the panel says so
// and its Enter AR button tries again.

if (questApp) {
  const arSupported = await Promise.resolve(navigator.xr?.isSessionSupported?.('immersive-ar'))
    .then(Boolean, () => false);
  const signInReturn = Boolean(signedIn || signInError);
  if (shouldEnterArOnLoad({ questApp, arSupported, signInReturn })) {
    startArSession(world).catch((err) => {
      console.warn('[CompanionScan] AR did not start on launch:', err);
      desktopOverlay.reportArError(err);
    });
  }
}
