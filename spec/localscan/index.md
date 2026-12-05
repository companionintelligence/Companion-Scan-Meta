# Local scan: keyframes to a server on this network

A capture sends its keyframe through the local scan client,
`webxr-ar-ai/src/scan/LocalScanClient.js`, to the scan routes of the CV server in
`cv-server/localscan/api.py`: `POST /v1/scans` for the first keyframe of a scan, and
`POST /v1/scans/{scan_id}/keyframes` for the later ones. The client checks the camera
consent and the server's address before it makes a request. The server checks the consent
again before it keeps a keyframe. This model follows those two files and
`webxr-ar-ai/src/net/localOnly.js`. When the client gets a keyframe is in
[the capture spec](../capture/index.md).

The model has one local scan server, and an address that points at it or at a host that is
not on this network. It leaves out the API token, the detector, the request limits, server
errors other than a missing scan, and the planes sent with each keyframe. It takes the
requests for one keyframe as one step, made with the consent that came with the keyframe.

## Story: Keyframes stay on this network

> As a person scanning my home, I want my keyframes to go only to a server on my own
> network, so that a mistyped or public address never receives them.

### The client sends keyframes only to a host on this network

Before each request the client resolves the address, the server's or, for a same-origin
server, the page's own, and refuses any host that is not on this network: loopback, a
private or link-local address, or a `.local` or `.localhost` name. A refused keyframe makes
no request. The address can change at any time, from the overlay's server field or a
`?server=` link.

```quint
type Outcome = NoRequest | RefusedWithoutConsent | RefusedOffNetwork | ScanCreated | KeyframeAppended | ScanStartedAgain | ServerRefusedWithoutConsent

type LocalScanState = {
  cameraOn: bool,
  serverLocal: bool,
  clientScan: bool,
  serverScan: bool,
  keptKeyframes: int,
  keptConsent: bool,
  last: Outcome,
}

pure val initial: LocalScanState = {
  cameraOn: false,
  serverLocal: true,
  clientScan: false,
  serverScan: false,
  keptKeyframes: 0,
  keptConsent: false,
  last: NoRequest,
}

pure def requestSent(s: LocalScanState): bool =
  s.last == ScanCreated or s.last == KeyframeAppended or s.last == ScanStartedAgain

pure def canPointAtOtherHost(s: LocalScanState): bool = s.serverLocal
pure def pointAtOtherHost(s: LocalScanState): LocalScanState =
  { ...s, serverLocal: false, last: NoRequest }

pure def canPointAtLocalServer(s: LocalScanState): bool = not(s.serverLocal)
pure def pointAtLocalServer(s: LocalScanState): LocalScanState =
  { ...s, serverLocal: true, last: NoRequest }

pure def canRefuseOffNetwork(s: LocalScanState): bool = s.cameraOn and not(s.serverLocal)
pure def refuseOffNetwork(s: LocalScanState): LocalScanState =
  { ...s, last: RefusedOffNetwork }

pure def alwaysRequestsStayOnThisNetwork(s: LocalScanState): bool =
  requestSent(s) implies s.serverLocal

pure def sometimesRefusedOffNetwork(s: LocalScanState): bool =
  s.last == RefusedOffNetwork
```

## Story: Keyframes need the camera consent

> As a person scanning my home, I want every keyframe to carry my camera opt-in, and the
> server to keep none without it.

### The client sends no keyframe without the camera consent

The consent is `{ camera: true, granted_at }` while the camera is on, and null while it is
off. The client gets it with each keyframe and refuses a keyframe without it, before it
makes a request. It sends that consent with each request for the keyframe: the first one of
a scan, each later one, and the new scan that follows a 404.

```quint
pure def canTurnCameraOn(s: LocalScanState): bool = not(s.cameraOn)
pure def turnCameraOn(s: LocalScanState): LocalScanState =
  { ...s, cameraOn: true, last: NoRequest }

pure def canTurnCameraOff(s: LocalScanState): bool = s.cameraOn
pure def turnCameraOff(s: LocalScanState): LocalScanState =
  { ...s, cameraOn: false, last: NoRequest }

pure def canRefuseWithoutConsent(s: LocalScanState): bool = not(s.cameraOn)
pure def refuseWithoutConsent(s: LocalScanState): LocalScanState =
  { ...s, last: RefusedWithoutConsent }

pure def alwaysRequestsCarryTheConsent(s: LocalScanState): bool =
  requestSent(s) implies s.cameraOn
```

### The server keeps a keyframe only with the camera consent

A request with keyframes and no camera consent gets 403 before anything is written,
whichever client sends it. A stored scan keeps the consent it was last given, with the time
the server accepted it.

```quint
pure def canPostWithoutConsent(s: LocalScanState): bool = true
pure def postWithoutConsent(s: LocalScanState): LocalScanState =
  { ...s, last: ServerRefusedWithoutConsent }

pure def alwaysKeptKeyframesHaveConsent(s: LocalScanState): bool =
  s.keptKeyframes > 0 implies s.keptConsent

pure def sometimesServerRefusedWithoutConsent(s: LocalScanState): bool =
  s.last == ServerRefusedWithoutConsent
```

## Story: Later keyframes go to the same scan

> As a person scanning a room, I want each capture to add to the scan my first capture
> started, and a new scan to start when the server no longer has it, so that a capture is
> not lost to a cleared server.

### The first keyframe creates a scan and later ones append to it

The client keeps the id of the scan the server created, for as long as the page is open,
and appends each later keyframe to it. The server can lose a scan, for example when its data
folder is cleared. The client learns it from the next keyframe: the server answers 404, and
the client forgets the id and creates a new scan with the same keyframe. The loss can come
long before that keyframe or just before it, so a new scan can follow any keyframe the server
kept. A reload of the page starts with no scan id and the camera off.

```quint
pure def canCreateScan(s: LocalScanState): bool =
  s.cameraOn and s.serverLocal and not(s.clientScan)
pure def createScan(s: LocalScanState): LocalScanState =
  { ...s, clientScan: true, serverScan: true, keptKeyframes: 1, keptConsent: true, last: ScanCreated }

pure def canAppendKeyframe(s: LocalScanState): bool =
  s.cameraOn and s.serverLocal and s.clientScan and s.serverScan
pure def appendKeyframe(s: LocalScanState): LocalScanState =
  { ...s, keptKeyframes: s.keptKeyframes + 1, keptConsent: true, last: KeyframeAppended }

pure def canStartScanAgain(s: LocalScanState): bool =
  s.cameraOn and s.serverLocal and s.clientScan
pure def startScanAgain(s: LocalScanState): LocalScanState =
  { ...s, serverScan: true, keptKeyframes: 1, keptConsent: true, last: ScanStartedAgain }

pure def canLoseScan(s: LocalScanState): bool = s.serverScan
pure def loseScan(s: LocalScanState): LocalScanState =
  { ...s, serverScan: false, keptKeyframes: 0, keptConsent: false, last: NoRequest }

pure def canReloadPage(s: LocalScanState): bool = s.clientScan or s.cameraOn
pure def reloadPage(s: LocalScanState): LocalScanState =
  { ...s, cameraOn: false, clientScan: false, last: NoRequest }

pure def alwaysAppendsGoToAScanTheServerHas(s: LocalScanState): bool =
  (s.last == KeyframeAppended implies (s.clientScan and s.serverScan)) and
  (s.last == ScanStartedAgain implies (s.clientScan and s.serverScan and s.keptKeyframes == 1))

pure def sometimesKeyframeAppended(s: LocalScanState): bool =
  s.last == KeyframeAppended

pure def sometimesScanStartedAgain(s: LocalScanState): bool =
  s.last == ScanStartedAgain
```
