"""
CV Server — FastAPI inference server for the Companion Scan pipeline.

Local scan API (runs without torch or a GPU; see localscan/ and docs/data-contract.md):
  POST /v1/scans                       capture payload in, detections out
  POST /v1/scans/{scan_id}/keyframes   more keyframes for a scan
  GET  /v1/scans/{scan_id}             the stored scan record

GPU endpoints (need torch and the model weights):
  POST /v1/detect   — GroundingDINO object detection
  POST /v1/segment  — Grounded SAM 2 segmentation
  POST /v1/florence — Florence-2 caption + object detection
  POST /v1/gltf     — Receive and store glTF export
  GET  /v1/gltf     — List stored exports
  GET  /v1/gltf/{name} — Download a stored export
  GET  /v1/health   — Health / readiness check

All image endpoints accept:
  { "image": "<base64 JPEG>", ... }
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from PIL import Image
from pydantic import BaseModel

from localscan import ScanStore, build_router as build_local_scan_router, detector_from_env
from localscan.security import RequireBearerToken, cors_origins_from_env, load_or_create_token
from localscan.store import DEFAULT_DATA_DIR

try:  # torch is needed only by the GPU endpoints; the local scan API runs without it
    import torch
except ImportError:
    torch = None

logger = logging.getLogger("cv-server")
logging.basicConfig(level=logging.INFO, format="%(levelname)s  %(name)s  %(message)s")


def _cuda_available() -> bool:
    return torch is not None and torch.cuda.is_available()


def _require_torch() -> None:
    if torch is None:
        raise HTTPException(
            status_code=503,
            detail="This endpoint needs torch and the model weights (GPU server). "
                   "The local scan API is /v1/scans and runs without them.",
        )


DEVICE = "cuda" if _cuda_available() else "cpu"

# Everything the server keeps lives on the data volume (CV_DATA_DIR), not in /tmp.
DATA_DIR = Path(os.getenv("CV_DATA_DIR") or DEFAULT_DATA_DIR)
GLTF_STORE = Path(os.getenv("GLTF_STORE") or (DATA_DIR / "gltf"))
GLTF_STORE.mkdir(parents=True, exist_ok=True)

# The API token (see localscan/security.py). Never logged; the file is the only copy.
API_TOKEN = load_or_create_token(os.environ, DATA_DIR)

# ---------------------------------------------------------------------------
# Lazy model registry
# ---------------------------------------------------------------------------

_models: dict[str, Any] = {}


def _gdino():
    if "gdino" not in _models:
        logger.info("Loading GroundingDINO…")
        from groundingdino.util.inference import load_model, predict
        import groundingdino.datasets.transforms as T
        import groundingdino

        pkg_dir = Path(groundingdino.__file__).parent
        cfg     = pkg_dir / "config" / "GroundingDINO_SwinT_OGC.py"
        weights = Path("/weights/groundingdino_swint_ogc.pth")

        model = load_model(str(cfg), str(weights), device=DEVICE)
        model.eval()

        transform = T.Compose([
            T.RandomResize([800], max_size=1333),
            T.ToTensor(),
            T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ])
        _models["gdino"] = (model, transform, predict)
        logger.info("GroundingDINO ready on %s", DEVICE)
    return _models["gdino"]


def _sam2():
    if "sam2" not in _models:
        logger.info("Loading SAM 2…")
        from sam2.build_sam import build_sam2
        from sam2.sam2_image_predictor import SAM2ImagePredictor

        cfg     = "sam2_hiera_large.yaml"
        weights = Path("/weights/sam2_hiera_large.pt")
        sam     = build_sam2(cfg, str(weights), device=DEVICE)
        _models["sam2"] = SAM2ImagePredictor(sam)
        logger.info("SAM 2 ready on %s", DEVICE)
    return _models["sam2"]


def _florence():
    if "florence" not in _models:
        logger.info("Loading Florence-2…")
        from transformers import AutoProcessor, AutoModelForCausalLM

        model_id = os.getenv("FLORENCE_MODEL_ID", "microsoft/Florence-2-large")
        processor = AutoProcessor.from_pretrained(model_id, trust_remote_code=True)
        model     = AutoModelForCausalLM.from_pretrained(
            model_id, trust_remote_code=True, torch_dtype=torch.float16
        ).to(DEVICE)
        model.eval()
        _models["florence"] = (model, processor)
        logger.info("Florence-2 ready on %s", DEVICE)
    return _models["florence"]


# ---------------------------------------------------------------------------
# Pydantic models
# ---------------------------------------------------------------------------

class DetectRequest(BaseModel):
    image: str
    prompt: str = "object . person . chair . table . cup . bottle . door . screen"
    box_threshold: float = 0.35
    text_threshold: float = 0.25
    # Detector id from MODEL_REGISTRY; GroundingDINO is the only detector
    # currently wired, additional ids should branch here.
    model: str | None = None


class SegmentRequest(BaseModel):
    image: str
    boxes: list[list[float]]      # List of [cx, cy, w, h] normalised


class FlorenceRequest(BaseModel):
    image: str
    task: str = "<MORE_DETAILED_CAPTION>"   # or <OD>, <CAPTION>, etc.
    text_input: str | None = None


# ---------------------------------------------------------------------------
# FastAPI app
# ---------------------------------------------------------------------------

app = FastAPI(title="Companion Scan CV Server", version="1.0.0")

@app.exception_handler(RequestValidationError)
async def invalid_request(request, exc):
    if request.url.path == "/v1/scans" or request.url.path.startswith("/v1/scans/"):
        # A frame-level validation error can include its entire input, including
        # the JPEG. Keep request data out of the response and headset logs.
        return JSONResponse(status_code=422, content={"detail": "Invalid scan data. Check the frame and pose."})
    return await request_validation_exception_handler(request, exc)


# Every /v1 route needs the bearer token (added first, so CORS answers outside it).
app.add_middleware(RequireBearerToken, token=API_TOKEN)

# Browsers get cross-origin access only for the origins listed in CORS_ALLOW_ORIGINS.
# The default is none: the app is served by the dev proxy, which is same-origin. '*' is refused.
_cors_origins = cors_origins_from_env(os.environ)
if _cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors_origins,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )


@app.get("/healthz")
async def healthz():
    """Liveness for container healthchecks. Reveals nothing, and needs no token."""
    return {"status": "ok"}

# Local scan API: one detector per process, chosen by CV_DETECTOR (stub by default).
_local_detector = None


def _local_scan_detector():
    global _local_detector
    if _local_detector is None:
        _local_detector = detector_from_env()
    return _local_detector


app.include_router(build_local_scan_router(ScanStore.from_env(), _local_scan_detector))


@app.get("/v1/health")
async def health():
    return {
        "status": "ok",
        "device": DEVICE,
        "cuda": _cuda_available(),
        "torch": torch is not None,
        "local_detector": os.getenv("CV_DETECTOR", "stub").strip().lower(),
    }


# ---------------------------------------------------------------------------
# /v1/models — model registry
# ---------------------------------------------------------------------------
# To add a detector: append an entry here, add a lazy loader (see _gdino),
# and branch on `req.model` in /v1/detect. Clients discover models at boot
# and cycle through whatever this returns.

MODEL_REGISTRY = [
    # The Quest app's default: capture posts keyframes to /v1/scans (stub or GroundingDINO).
    {"id": "Local", "label": "Local scan", "kind": "detect",
     "endpoints": ["/v1/scans"]},
    {"id": "Florence", "label": "Florence-2", "kind": "caption+detect",
     "endpoints": ["/v1/florence"]},
    {"id": "GDino", "label": "GroundingDINO", "kind": "detect",
     "endpoints": ["/v1/detect"]},
    {"id": "SAM2", "label": "GroundingDINO + SAM 2", "kind": "detect+segment",
     "endpoints": ["/v1/detect", "/v1/segment"]},
]


@app.get("/v1/models")
async def list_models():
    return {"models": MODEL_REGISTRY}


# ---------------------------------------------------------------------------
# /v1/detect — GroundingDINO
# ---------------------------------------------------------------------------

@app.post("/v1/detect")
async def detect(req: DetectRequest):
    _require_torch()
    try:
        model, transform, predict = _gdino()
        pil_img = _decode_image(req.image)
        img_tensor, _ = transform(pil_img, None)

        with torch.no_grad():
            boxes, logits, phrases = predict(
                model=model,
                image=img_tensor,
                caption=req.prompt,
                box_threshold=req.box_threshold,
                text_threshold=req.text_threshold,
                device=DEVICE,
            )

        detections = [
            {
                "label": phrase,
                "cx": float(box[0]),
                "cy": float(box[1]),
                "confidence": float(logit),
                "bbox_cxcywh": [float(v) for v in box],
            }
            for box, logit, phrase in zip(boxes, logits, phrases)
        ]
        return {"detections": detections}
    except Exception as exc:
        logger.exception("Detection error")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# /v1/segment — Grounded SAM 2
# ---------------------------------------------------------------------------

@app.post("/v1/segment")
async def segment(req: SegmentRequest):
    _require_torch()
    try:
        import numpy as np

        predictor = _sam2()
        pil_img   = _decode_image(req.image)
        img_np    = np.array(pil_img)
        w, h      = pil_img.size

        # Convert normalised cx/cy/bw/bh → pixel x1y1x2y2
        input_boxes = []
        for box in req.boxes:
            cx, cy, bw, bh = box
            x1 = int((cx - bw / 2) * w)
            y1 = int((cy - bh / 2) * h)
            x2 = int((cx + bw / 2) * w)
            y2 = int((cy + bh / 2) * h)
            input_boxes.append([x1, y1, x2, y2])

        predictor.set_image(img_np)
        import numpy as np
        masks_out, scores_out, _ = predictor.predict(
            box=np.array(input_boxes),
            multimask_output=False,
        )

        segments = []
        for i, (mask, score) in enumerate(zip(masks_out, scores_out)):
            rle = _mask_to_rle(mask[0] if mask.ndim == 3 else mask)
            segments.append({
                "index": i,
                "score": float(score[0] if hasattr(score, "__len__") else score),
                "rle": rle,
                "area": int((mask[0] if mask.ndim == 3 else mask).sum()),
            })
        return {"segments": segments}
    except Exception as exc:
        logger.exception("Segmentation error")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# /v1/florence — Florence-2
# ---------------------------------------------------------------------------

@app.post("/v1/florence")
async def florence(req: FlorenceRequest):
    _require_torch()
    try:
        model, processor = _florence()
        pil_img = _decode_image(req.image)

        inputs = processor(
            text=req.task,
            images=pil_img,
            return_tensors="pt",
        ).to(DEVICE, torch.float16)

        with torch.no_grad():
            generated_ids = model.generate(
                input_ids=inputs["input_ids"],
                pixel_values=inputs["pixel_values"],
                max_new_tokens=1024,
                num_beams=3,
            )

        generated_text = processor.batch_decode(generated_ids, skip_special_tokens=False)[0]
        parsed = processor.post_process_generation(
            generated_text,
            task=req.task,
            image_size=(pil_img.width, pil_img.height),
        )
        return {"task": req.task, "result": parsed}
    except Exception as exc:
        logger.exception("Florence error")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# /v1/gltf — Upload + store glTF export
# ---------------------------------------------------------------------------

@app.post("/v1/gltf")
async def upload_gltf(file: UploadFile = File(...)):
    try:
        content  = await file.read()
        filename = _safe_gltf_name(file.filename) or f"export_{uuid.uuid4().hex}.glb"
        dest     = GLTF_STORE / filename
        dest.write_bytes(content)
        logger.info("Saved glTF: %s (%d bytes)", dest, len(content))
        return {"status": "saved", "path": str(dest), "bytes": len(content)}
    except Exception as exc:
        logger.exception("glTF upload error")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/v1/gltf")
async def list_gltf():
    """List stored scan exports, newest first (consumed by the desktop viewer)."""
    files = sorted(
        (f for f in GLTF_STORE.iterdir() if f.is_file() and f.suffix in (".glb", ".gltf")),
        key=lambda f: f.stat().st_mtime,
        reverse=True,
    )
    return {
        "files": [
            {
                "name": f.name,
                "bytes": f.stat().st_size,
                "modified": datetime.fromtimestamp(f.stat().st_mtime, tz=timezone.utc).isoformat(),
            }
            for f in files
        ]
    }


@app.get("/v1/gltf/{filename}")
async def get_gltf(filename: str):
    """Serve a stored scan export by name."""
    safe = _safe_gltf_name(filename)
    if not safe or safe != filename:
        raise HTTPException(status_code=400, detail="Invalid filename")
    path = GLTF_STORE / safe
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(path, media_type="model/gltf-binary", filename=safe)


def _safe_gltf_name(name: str | None) -> str | None:
    """Restrict filenames to a single safe path component."""
    if not name:
        return None
    name = Path(name).name  # strip any directory components
    if name in ("", ".", "..") or not re.fullmatch(r"[A-Za-z0-9._-]+", name):
        return None
    return name


# ---------------------------------------------------------------------------
# Utilities
# ---------------------------------------------------------------------------

def _decode_image(b64: str) -> Image.Image:
    img_bytes = base64.b64decode(b64)
    return Image.open(io.BytesIO(img_bytes)).convert("RGB")


def _mask_to_rle(mask) -> dict:
    """Simple RLE encoding for a boolean numpy mask."""
    import numpy as np

    flat  = mask.flatten(order="F").astype(bool)
    diffs = np.diff(flat.view(np.uint8), prepend=0, append=0)
    starts = list(np.where(diffs == 1)[0] + 1)
    ends   = list(np.where(diffs == 255)[0] + 1)
    counts = [e - s for s, e in zip(starts, ends)]
    return {"size": list(mask.shape), "counts": counts, "starts": starts}
