# Camera opt-in and capture presses

The headset app in `webxr-ar-ai/` keeps the passthrough camera off until someone turns it
on, with the Left stick in AR or the camera button on the overlay. A capture press (Right A)
places scene pins from the headset's own room model. It reads a camera frame only while the
camera is on, and a press with the camera on, in a room with no scene data, starts the
headset's room scan (Space Setup) instead, unless this session has asked for it already and
the headset has not refused. This model follows `src/privacy/capturePolicy.js`,
`src/pipeline/PipelineB.js`, `src/scan/payload.js`, and the session handlers and
`_doCapture` in `src/main.js`, with the default model, Local, which hands each frame to the
local scan client as a keyframe. What the client then does with a keyframe is in
[the local scan spec](../localscan/index.md).

The model assumes the session offers `initiateRoomCapture`. Where it does not, a press that
would start Space Setup captures instead. It assumes the Local model is in force, and leaves
out the other models that Right B picks (Florence, GDino and SAM2), the busy flag of an
export, a camera that is not ready yet, and the frame's pose and pixels.

## Story: The camera is off until someone turns it on

> As a person wearing the headset, I want the camera off whenever the app opens, and off
> again when I leave AR, so that no frame is taken by a setting I forgot.

### The camera is off when the app opens

The camera starts off on every load of the page: `PipelineB` and `AppState` both start with
it off, as `CAMERA_DEFAULT_ON` in `capturePolicy.js` says, and nothing keeps the choice. A
frame is read only after someone turns the camera on: in AR with the Left stick, or outside
AR with the overlay's camera button. A reload of the page opens the app again, with the
camera off.

```quint
type Happened = Opened | CameraTurnedOn | CameraTurnedOff | EnteredAr | LeftAr | RoomFound | RoomSetupFailed | PressedWithCameraOff | PressedStartedRoomSetup | PressedReadFrame | KeyframeSent | KeyframeHeldBack | RoomLost

type CaptureState = {
  inAr: bool,
  cameraOn: bool,
  grantedAt: bool,
  sceneData: bool,
  roomSetupAsked: bool,
  frameInFlight: bool,
  last: Happened,
}

pure val initial: CaptureState = {
  inAr: false,
  cameraOn: false,
  grantedAt: false,
  sceneData: false,
  roomSetupAsked: false,
  frameInFlight: false,
  last: Opened,
}

pure def canReopenApp(s: CaptureState): bool = not(s.inAr)
pure def reopenApp(s: CaptureState): CaptureState = initial

pure def canTurnCameraOn(s: CaptureState): bool = not(s.cameraOn)
pure def turnCameraOn(s: CaptureState): CaptureState =
  { ...s, cameraOn: true, grantedAt: true, last: CameraTurnedOn }

pure def canTurnCameraOff(s: CaptureState): bool = s.cameraOn
pure def turnCameraOff(s: CaptureState): CaptureState =
  { ...s, cameraOn: false, grantedAt: false, last: CameraTurnedOff }

pure def alwaysCameraOffWhenTheAppOpens(s: CaptureState): bool =
  s.last == Opened implies (not(s.cameraOn) and not(s.frameInFlight))
```

### Leaving AR turns the camera off

When the session ends, the app turns the camera off: it stops the stream and removes the
camera component, so the camera does not start again when the headset comes back. The
session's planes and meshes end with it, because the scene understanding system drops them.
The next session has none until the headset finds the room again. Entering AR does not turn
the camera on, and clears the room scan request of the last session.

```quint
pure def canEnterAr(s: CaptureState): bool = not(s.inAr)
pure def enterAr(s: CaptureState): CaptureState =
  { ...s, inAr: true, roomSetupAsked: false, last: EnteredAr }

pure def canLeaveAr(s: CaptureState): bool = s.inAr
pure def leaveAr(s: CaptureState): CaptureState =
  { ...s, inAr: false, cameraOn: false, grantedAt: false, sceneData: false, last: LeftAr }

pure def alwaysLeavingArTurnsTheCameraOff(s: CaptureState): bool =
  s.last == LeftAr implies (not(s.cameraOn) and not(s.grantedAt))
```

### The consent is dated while the camera is on

Turning the camera on records when it happened (`_grantedAt`), and turning it off clears
it. The consent that goes with a keyframe, `{ camera: true, granted_at }`, is built from
that record once, when the keyframe goes to the local scan client after the encode, and is
null if the camera is off at that moment.

```quint
pure def alwaysConsentRecordedExactlyWhileTheCameraIsOn(s: CaptureState): bool =
  s.grantedAt == s.cameraOn
```

## Story: A capture press reads a frame only with the camera on

> As a person scanning a room, I want a capture press with the camera off to place the scene
> pins only, and a frame to be sent only if the camera is on after the encode, so that
> turning the camera off can stop a frame that is still being encoded.

### A press with the camera off reads no frame

A press in AR places the scene pins from the headset's planes and meshes first. With the
camera off, that is all it does: no frame is read, encoded or sent, and no room scan starts.
A press while an earlier capture is still under way does nothing.

```quint
pure def roomSetupAllowed(s: CaptureState): bool =
  s.cameraOn and not(s.sceneData) and not(s.roomSetupAsked)

pure def canPressWithCameraOff(s: CaptureState): bool =
  s.inAr and not(s.frameInFlight) and not(s.cameraOn)
pure def pressWithCameraOff(s: CaptureState): CaptureState =
  { ...s, last: PressedWithCameraOff }

pure def canPressReadsFrame(s: CaptureState): bool =
  s.inAr and not(s.frameInFlight) and s.cameraOn and not(roomSetupAllowed(s))
pure def pressReadsFrame(s: CaptureState): CaptureState =
  { ...s, frameInFlight: true, last: PressedReadFrame }

pure def alwaysPressWithCameraOffReadsNoFrame(s: CaptureState): bool =
  (s.last == PressedReadFrame or s.last == PressedStartedRoomSetup) implies s.cameraOn

pure def sometimesScenePinsOnly(s: CaptureState): bool =
  s.last == PressedWithCameraOff
```

### A keyframe is sent only if the camera is on after the encode, with the consent

The frame is encoded off the main thread, and the consent is read after that, when the
keyframe goes to the local scan client. If the camera is off at that moment, because the Left
stick, the overlay or leaving AR turned it off in the meantime, the consent is null and the
client refuses the keyframe, so the frame is not sent.

```quint
pure def canHandOverKeyframe(s: CaptureState): bool = s.frameInFlight and s.cameraOn
pure def handOverKeyframe(s: CaptureState): CaptureState =
  { ...s, frameInFlight: false, last: KeyframeSent }

pure def canHoldBackKeyframe(s: CaptureState): bool = s.frameInFlight and not(s.cameraOn)
pure def holdBackKeyframe(s: CaptureState): CaptureState =
  { ...s, frameInFlight: false, last: KeyframeHeldBack }

pure def alwaysKeyframeLeavesWithCameraOnAndConsent(s: CaptureState): bool =
  (s.last == KeyframeSent implies (s.cameraOn and s.grantedAt)) and
  (s.last == KeyframeHeldBack implies not(s.cameraOn))

pure def sometimesKeyframeSent(s: CaptureState): bool = s.last == KeyframeSent
pure def sometimesKeyframeHeldBack(s: CaptureState): bool = s.last == KeyframeHeldBack
```

## Story: The room scan starts only when asked

> As a person in a room the headset has no scene data for, I want Space Setup to start only
> from a capture press with the camera on, so that it never starts by itself.

### Space Setup starts only from a press with the camera on, in a room with no scene data

A press starts Space Setup only in AR, with the camera on, when the session has no planes or
meshes, and when this session has not asked already. That press reads no frame: the next
press captures. If the headset refuses to start it, the request is cleared and a later press
may ask again. The room's planes and meshes can appear at any time in AR, from Space Setup
or because the headset already has them, and can go again when the headset stops reporting
them.

```quint
pure def canFindRoom(s: CaptureState): bool = s.inAr and not(s.sceneData)
pure def findRoom(s: CaptureState): CaptureState =
  { ...s, sceneData: true, last: RoomFound }

pure def canLoseRoom(s: CaptureState): bool = s.inAr and s.sceneData
pure def loseRoom(s: CaptureState): CaptureState =
  { ...s, sceneData: false, last: RoomLost }

pure def canPressStartsRoomSetup(s: CaptureState): bool =
  s.inAr and not(s.frameInFlight) and roomSetupAllowed(s)
pure def pressStartsRoomSetup(s: CaptureState): CaptureState =
  { ...s, roomSetupAsked: true, last: PressedStartedRoomSetup }

pure def canFailRoomSetup(s: CaptureState): bool = s.roomSetupAsked
pure def failRoomSetup(s: CaptureState): CaptureState =
  { ...s, roomSetupAsked: false, last: RoomSetupFailed }

pure def alwaysRoomSetupOnlyFromAPressWithTheCameraOn(s: CaptureState): bool =
  s.last == PressedStartedRoomSetup implies
    (s.inAr and s.cameraOn and not(s.sceneData) and s.roomSetupAsked and not(s.frameInFlight))

pure def sometimesRoomSetupStarted(s: CaptureState): bool =
  s.last == PressedStartedRoomSetup
```
