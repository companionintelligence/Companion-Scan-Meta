"""Read one local scan and nominate overlapping pairs without modifying the scan."""
from __future__ import annotations

import argparse
from collections import deque
from dataclasses import dataclass
from hashlib import sha256
import io
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from .contract import MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, KeyframeOut, ScanRecord
from .store import ScanNotFound, ScanStore


@dataclass
class View:
    frame: KeyframeOut
    digest: str
    center: np.ndarray
    rotation: np.ndarray
    cells: list[tuple[int, int]]
    rays: np.ndarray
    descriptors: np.ndarray | None


def _view(folder: Path, frame: KeyframeOut, orb) -> View:
    relative = f"keyframes/{frame.keyframe_id}.jpg"
    image = frame.image
    path = folder / relative
    if (image.file != relative or path.is_symlink() or not path.is_file()
            or not 0 < path.stat().st_size <= MAX_IMAGE_BYTES
            or not 0 < image.width <= MAX_IMAGE_SIDE or not 0 < image.height <= MAX_IMAGE_SIDE):
        raise ValueError("Invalid keyframe file")
    frame.intrinsics.check_image(image.width, image.height)
    raw = path.read_bytes()
    with Image.open(io.BytesIO(raw), formats=["JPEG"]) as decoded:
        if decoded.size != (image.width, image.height):
            raise ValueError("Keyframe dimensions changed")
        decoded.thumbnail((800, 800))
        gray = np.array(decoded.convert("L"))
    points, descriptors = orb.detectAndCompute(gray, None)
    cells = [(int(k.pt[0] * 3 / gray.shape[1]), int(k.pt[1] * 3 / gray.shape[0])) for k in points]
    p, q = frame.pose.position, frame.pose.quaternion
    rotation = np.array([q.x, q.y, q.z, q.w])
    rotation /= np.linalg.norm(rotation)
    # ORB indexes pixel centers from zero. WebXR has +Y up and looks along -Z.
    x, y, z, w = rotation
    cross = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    camera_to_world = np.eye(3) + 2 * (w * cross + cross @ cross)
    uv = np.array([k.pt for k in points]).reshape(-1, 2)
    uv = (uv + 0.5) * [image.width / gray.shape[1], image.height / gray.shape[0]]
    k = frame.intrinsics
    rays = np.column_stack(((uv[:, 0] - k.cx) / k.fx, (k.cy - uv[:, 1]) / k.fy, -np.ones(len(uv))))
    rays = rays @ camera_to_world.T
    rays /= np.linalg.norm(rays, axis=1, keepdims=True)
    return View(frame, sha256(raw).hexdigest(), np.array([p.x, p.y, p.z]), rotation, cells, rays, descriptors)


def _continues(a: View, b: View) -> bool:
    x, y = a.frame, b.frame
    return (x.captured_at_ms is not None and y.captured_at_ms is not None
            and 0 < y.captured_at_ms - x.captured_at_ms <= 10_000
            and (x.image.width, x.image.height, x.intrinsics) == (y.image.width, y.image.height, y.intrinsics)
            and math.dist(a.center, b.center) <= 0.5
            and abs(a.rotation @ b.rotation) >= math.cos(math.radians(25 / 2)))


def _support(a: View, b: View, matcher) -> int:
    if (a.digest == b.digest or not _continues(a, b) or min(len(a.cells), len(b.cells)) < 12):
        return 0
    # Translation perpendicular to each optical axis, insensitive to q versus -q.
    delta = b.center - a.center
    for view in (a, b):
        x, y, z, w = view.rotation
        axis = np.array([2*(x*z + y*w), 2*(y*z - x*w), 1 - 2*(x*x + y*y)])
        if np.linalg.norm(np.cross(axis, delta)) < 0.04:
            return 0

    def matches(left, right):
        return {m.queryIdx: m.trainIdx for m, n in matcher.knnMatch(left, right, k=2)
                if m.distance < 0.75 * n.distance}

    ab = matches(a.descriptors, b.descriptors)
    ba = matches(b.descriptors, a.descriptors)
    pairs = [(i, j) for i, j in ab.items() if ba.get(j) == i]
    if len(pairs) < 12:
        return 0
    # For a static point, the second ray turns against the translation, in
    # the plane of the first ray and both camera centers. Keep a tolerance
    # for the estimated passthrough lens and headset-to-camera offset.
    ii, jj = np.array(pairs).T
    ra, rb = a.rays[ii], b.rays[jj]
    lateral = delta - (ra @ delta)[:, None] * ra
    scale = np.linalg.norm(lateral, axis=1)
    turns = np.sum(lateral * rb, axis=1) < -math.sin(math.radians(0.2)) * scale
    aligned = np.abs(np.sum(np.cross(ra, delta) * rb, axis=1)) < math.sin(math.radians(3)) * scale
    pairs = [(i, j) for (i, j), good in zip(pairs, turns & aligned) if good]
    # Reject support concentrated on a single small patch.
    if (len(pairs) < 12 or len({a.cells[i] for i, _ in pairs}) < 4
            or len({b.cells[j] for _, j in pairs}) < 4):
        return 0
    return len(pairs)


def select_pairs(store: ScanStore, scan_id: str) -> dict:
    folder = store.scan_dir(scan_id)
    source = folder / "scan.json"
    if (folder.is_symlink() or source.is_symlink() or (folder / "keyframes").is_symlink()):
        raise ValueError("Linked scan data")
    raw = source.read_bytes()
    record = ScanRecord.model_validate_json(raw)
    if (record.scan_id != scan_id or not record.consent or not record.consent.camera
            or not record.client or not record.client.session_id):
        raise ValueError("Missing scan identity or consent")
    orb = cv2.ORB_create(nfeatures=600)
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
    recent: deque[View] = deque(maxlen=8)
    pairs = []
    selected = {}
    seen = set()
    previous = None
    for index, frame in enumerate(record.keyframes, 1):
        if frame.keyframe_id != f"kf-{index:04d}":
            raise ValueError("Invalid frame order")
        view = _view(folder, frame, orb)
        if previous is not None and not _continues(previous, view):
            recent.clear()
        previous = view
        if view.digest in seen:
            continue
        seen.add(view.digest)
        if recent:
            support, _, best = max((_support(prev, view, matcher), i, prev) for i, prev in enumerate(recent))
            if support:
                selected[best.frame.keyframe_id] = best.digest
                selected[frame.keyframe_id] = view.digest
                pairs.append({"reference": best.frame.keyframe_id, "target": frame.keyframe_id,
                              "mutual_matches": support})
        recent.append(view)
    if source.read_bytes() != raw:
        raise ValueError("Scan changed while selecting frames")
    return {"scan_id": scan_id, "scan_sha256": sha256(raw).hexdigest(), "measured": False,
            "offered": len(record.keyframes), "image_sha256": selected, "pairs": pairs}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scan_id")
    args = parser.parse_args()
    try:
        result = select_pairs(ScanStore.from_env(), args.scan_id)
    except (ScanNotFound, ValueError, OSError, Image.DecompressionBombError, cv2.error):
        parser.error("Check the local scan ID, consent, session, poses and keyframe files.")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
