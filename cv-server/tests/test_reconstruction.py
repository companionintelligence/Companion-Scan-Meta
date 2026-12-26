"""Selection works on the local server's own committed JPEGs and record."""
import base64
from copy import deepcopy
import io
import json

import numpy as np
import pytest
from PIL import Image

from localscan.selection import select_pairs
from localscan.store import ScanStore


def _frames(request):
    rng = np.random.default_rng(52)
    texture = rng.integers(0, 256, size=(300, 448), dtype=np.uint8)
    frames = []
    for i, offset in enumerate([0, 1, 12, 25]):
        frame = deepcopy(request["keyframes"][0])
        buf = io.BytesIO()
        Image.fromarray(texture[:, offset:offset + 400]).save(buf, format="JPEG", quality=94)
        frame["image"].update(width=400, height=300, base64=base64.b64encode(buf.getvalue()).decode())
        frame["intrinsics"].update(fx=240, fy=240, cx=200, cy=150)
        frame["captured_at_ms"] += i * 1000
        frame["client_keyframe_id"] = f"cap-{i + 1}"
        frame["pose"]["position"]["x"] = offset / 100
        frames.append(frame)
    return frames


def _create(client, request, frames):
    response = client.post("/v1/scans", json={**request, "keyframes": frames})
    assert response.status_code == 201, response.text
    return response.json()["scan_id"]


def test_candidates_use_sideways_motion_and_shared_texture(client, data_root, example_request):
    frames = _frames(example_request)
    scan_id = _create(client, example_request, frames)
    store = ScanStore(data_root)
    record = store.read(scan_id)
    chosen = select_pairs(store, scan_id)
    assert chosen["offered"] == 4 and chosen["measured"] is False
    assert [p["target"] for p in chosen["pairs"]] == ["kf-0003", "kf-0004"]
    assert all(p["mutual_matches"] >= 12 for p in chosen["pairs"])
    assert store.read(scan_id) == record
    assert len(chosen["image_sha256"]) >= 3
    assert chosen == select_pairs(store, scan_id)


@pytest.mark.parametrize("change", ["duplicate", "pan", "forward", "turn", "lens", "gap",
                                    "clock", "missing_time", "unrelated", "split", "backwards"])
def test_no_pair_without_a_coherent_baseline(change, client, data_root, example_request):
    first, second = _frames(example_request)[::2]
    frames = [first, second]
    if change == "duplicate":
        second["image"] = first["image"]
    elif change == "backwards":
        second["pose"]["position"]["x"] *= -1
    elif change == "pan":
        second["pose"]["position"] = first["pose"]["position"]
    elif change == "forward":
        second["pose"]["position"].update(x=0, z=0.25)
    elif change == "turn":
        second["pose"]["quaternion"].update(y=1, w=0)
    elif change == "lens":
        second["intrinsics"]["fx"] += 5
    elif change == "gap":
        second["captured_at_ms"] += 10000
    elif change == "clock":
        second["captured_at_ms"] = first["captured_at_ms"]
    elif change == "missing_time":
        second["captured_at_ms"] = None
    elif change == "unrelated":
        buf = io.BytesIO()
        Image.new("L", (400, 300)).save(buf, format="JPEG")
        second["image"]["base64"] = base64.b64encode(buf.getvalue()).decode()
    elif change == "split":
        middle = _frames(example_request)[1]
        middle["pose"]["position"]["x"] += 2
        frames.insert(1, middle)
    scan_id = _create(client, example_request, frames)
    assert select_pairs(ScanStore(data_root), scan_id)["pairs"] == []


@pytest.mark.parametrize("change", ["consent", "origin", "identity", "file", "missing", "truncated"])
def test_no_manifest_on_stale_or_invalid_source(change, client, data_root, example_request):
    scan_id = _create(client, example_request, _frames(example_request))
    store = ScanStore(data_root)
    record = store.read(scan_id)
    root = store.scan_dir(scan_id)
    if change == "consent":
        record["consent"]["camera"] = False
    elif change == "origin":
        record["client"]["session_id"] = None
    elif change == "identity":
        record["keyframes"][1]["keyframe_id"] = "kf-0001"
    elif change == "file":
        record["keyframes"][0]["image"]["file"] = "keyframes/kf-0002.jpg"
    elif change == "missing":
        (root / "keyframes/kf-0002.jpg").unlink()
    elif change == "truncated":
        (root / "keyframes/kf-0002.jpg").write_bytes(b"broken")
    (root / "scan.json").write_text(json.dumps(record))
    with pytest.raises((ValueError, OSError)):
        select_pairs(store, scan_id)


@pytest.mark.parametrize("change", ["rotation", "position", "principal", "focal", "consent"])
def test_invalid_input_is_rejected_without_echoing_jpegs(change, client, example_request):
    body = deepcopy(example_request)
    frame = body["keyframes"][0]
    if change == "rotation":
        frame["pose"]["quaternion"]["w"] = 0.5
    elif change == "position":
        frame["pose"]["position"]["y"] = float("nan")
    elif change == "principal":
        frame["intrinsics"]["cx"] = frame["image"]["width"]
    elif change == "focal":
        frame["intrinsics"]["fx"] = "Infinity"
    elif change == "consent":
        body["consent"]["camera"] = "true"
    result = client.post("/v1/scans", content=json.dumps(body), headers={"Content-Type": "application/json"})
    assert result.status_code == 422
    assert frame["image"]["base64"] not in result.text


def test_bad_append_leaves_no_partial_jpeg_and_retry_succeeds(client, data_root, example_request):
    original, _, extra, broken = _frames(example_request)
    scan_id = _create(client, example_request, [original])
    folder = ScanStore(data_root).scan_dir(scan_id)
    before = {p.name: p.read_bytes() for p in folder.rglob("*") if p.is_file()}
    broken["image"]["base64"] = "AAAA"
    request = {"keyframes": [extra, broken], "consent": example_request["consent"]}
    url = f"/v1/scans/{scan_id}/keyframes"
    assert client.post(url, json=request).status_code == 422
    assert {p.name: p.read_bytes() for p in folder.rglob("*") if p.is_file()} == before
    request["keyframes"].pop()
    assert client.post(url, json=request).json()["keyframes"][0]["keyframe_id"] == "kf-0002"


def test_duplicate_images_do_not_vote_twice(client, data_root, example_request):
    views = _frames(example_request)
    first, second, duplicate = views[0], views[2], views[3]
    duplicate["image"] = second["image"]
    scan_id = _create(client, example_request, [first, second, duplicate])
    result = select_pairs(ScanStore(data_root), scan_id)
    assert [p["target"] for p in result["pairs"]] == ["kf-0002"]
    assert result["offered"] == 3


def test_manifest_write_failure_preserves_original(monkeypatch, client, data_root, example_request):
    scan_id = _create(client, example_request, example_request["keyframes"])
    store = ScanStore(data_root)
    before = store.read(scan_id)

    def fail(*args):
        raise OSError("disk full")

    monkeypatch.setattr("localscan.store.os.replace", fail)
    with pytest.raises(OSError):
        with store.capture(scan_id) as (record, write):
            record["planes"] = []
            write("kf-0002", b"new")
    assert store.read(scan_id) == before
    folder = store.scan_dir(scan_id)
    assert not (folder / "scan.json.tmp").exists()
    assert not (folder / "keyframes/kf-0002.jpg").exists()
