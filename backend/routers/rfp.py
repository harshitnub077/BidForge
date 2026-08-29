"""RFP ingestion: upload, parse, extract metadata, index for retrieval."""

from __future__ import annotations

import os
import tempfile
import threading
import time
import uuid
from typing import Optional

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    UploadFile,
)

from core.auth import get_current_user, require_org_id
from core.config import settings
from services.ai_layer import ai_service
from services.main_pipeline import sanitize_rfp_input
from services.vector_db import vector_db

router = APIRouter(prefix="/rfp", tags=["RFP"])

ALLOWED_EXTENSIONS = (".txt", ".md", ".pdf", ".docx", ".xlsx", ".pptx")
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
METADATA_CHARS = 15_000
CHUNK_CHARS = 1_000
CHUNK_OVERLAP = 120
EMBED_BATCH = 16
JOB_TTL_SECONDS = 60 * 60
MAX_JOBS = 500

# Job status lives in memory: it is progress for a single upload, not durable
# state. A TTL and a cap keep a long-lived process from growing without bound.
_JOBS: dict[str, dict] = {}
_JOBS_LOCK = threading.Lock()


def _prune_jobs() -> None:
    now = time.time()
    with _JOBS_LOCK:
        stale = [k for k, v in _JOBS.items() if now - v.get("created_at", now) > JOB_TTL_SECONDS]
        for key in stale:
            _JOBS.pop(key, None)
        if len(_JOBS) > MAX_JOBS:
            oldest = sorted(_JOBS.items(), key=lambda kv: kv[1].get("created_at", 0))
            for key, _ in oldest[: len(_JOBS) - MAX_JOBS]:
                _JOBS.pop(key, None)


def _set_job(document_id: str, owner: str, **fields) -> None:
    with _JOBS_LOCK:
        job = _JOBS.setdefault(
            document_id, {"created_at": time.time(), "owner": owner, "metadata": None}
        )
        job.update(fields)


def _chunk(text: str) -> list[str]:
    """Split with a small overlap so a requirement spanning a boundary is still
    retrievable from at least one chunk."""
    if len(text) <= CHUNK_CHARS:
        return [text] if text.strip() else []
    chunks: list[str] = []
    step = CHUNK_CHARS - CHUNK_OVERLAP
    for start in range(0, len(text), step):
        piece = text[start : start + CHUNK_CHARS]
        if piece.strip():
            chunks.append(piece)
        if start + CHUNK_CHARS >= len(text):
            break
    return chunks


def _extract_text(content: bytes, filename: str) -> str:
    lower = filename.lower()
    if lower.endswith((".txt", ".md")):
        return content.decode("utf-8", "replace")

    from markitdown import MarkItDown

    suffix = os.path.splitext(lower)[1] or ".bin"
    temp_path: Optional[str] = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as handle:
            handle.write(content)
            handle.flush()
            temp_path = handle.name
        result = MarkItDown().convert(temp_path)
        return result.text_content or ""
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


def process_upload_in_background(
    content: bytes, filename: str, org_id: str, document_id: str, token: str, owner: str
) -> None:
    """Parse, extract metadata, then index. Metadata is published before indexing
    so the studio can start autofilling while embeddings are still running."""
    try:
        _set_job(document_id, owner, status="parsing")
        extracted = _extract_text(content, filename)

        if not extracted.strip():
            _set_job(
                document_id,
                owner,
                status="error",
                error="No text could be extracted from this file. If it is a scanned PDF it needs OCR first.",
            )
            return

        safe_text = sanitize_rfp_input(extracted)

        _set_job(document_id, owner, status="extracting_metadata")
        metadata = ai_service.extract_rfp_metadata(safe_text[:METADATA_CHARS])
        if not metadata:
            _set_job(
                document_id,
                owner,
                status="error",
                error="The AI provider could not analyse this document. Its rate limit may be exhausted — you can still fill the brief manually.",
            )
            return

        _set_job(document_id, owner, status="ready", metadata=metadata, indexing=True)

        # Indexing is best-effort enrichment. The user already has what they need.
        if not ai_service.embeddings_available():
            _set_job(document_id, owner, indexing=False, indexed_chunks=0)
            return

        chunks = _chunk(safe_text)
        stored = 0
        for start in range(0, len(chunks), EMBED_BATCH):
            batch = chunks[start : start + EMBED_BATCH]
            vectors = ai_service.generate_embeddings(batch)
            if not vectors:
                print(f"Stopping indexing for {document_id}: embeddings unavailable.")
                break
            for chunk_text, vector in zip(batch, vectors):
                try:
                    vector_db.store_embedding(org_id, document_id, chunk_text, vector, token)
                    stored += 1
                except Exception as exc:
                    print(f"Failed to store chunk: {type(exc).__name__}: {exc}")
            # One short pause per batch of 16 rather than per chunk. The old code
            # slept four seconds between single chunks, so a 60-chunk document
            # took four minutes to index.
            if start + EMBED_BATCH < len(chunks):
                time.sleep(1)

        _set_job(document_id, owner, indexing=False, indexed_chunks=stored)

    except Exception as exc:
        print(f"Background processing error for {document_id}: {type(exc).__name__}: {exc}")
        _set_job(document_id, owner, status="error", error="Processing failed. Try uploading again.")


@router.get("/status/{document_id}")
def get_upload_status(document_id: str, current_user: dict = Depends(get_current_user)):
    """Poll the status of one upload.

    Scoped to the uploader: a document id is a guessable handle, and without this
    check any authenticated user could read another org's extracted RFP metadata.
    """
    _prune_jobs()
    with _JOBS_LOCK:
        job = _JOBS.get(document_id)
        snapshot = dict(job) if job else None

    if not snapshot or snapshot.get("owner") != current_user["user_id"]:
        raise HTTPException(status_code=404, detail="Document not found.")

    snapshot.pop("owner", None)
    snapshot.pop("created_at", None)
    return snapshot


@router.post("/upload")
async def upload_rfp(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    current_user: dict = Depends(get_current_user),
):
    """Accept an RFP, queue it for processing, return immediately.

    The organisation is whichever one the authenticated caller belongs to. It
    used to arrive as a form field and was only overwritten if the profile lookup
    happened to succeed, so a failed lookup meant embeddings were written under
    an org_id the client chose.
    """
    org_id = require_org_id(current_user)

    filename = file.filename or ""
    if not filename.lower().endswith(ALLOWED_EXTENSIONS):
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type. Accepted: {', '.join(ALLOWED_EXTENSIONS)}",
        )

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="The uploaded file is empty.")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File is too large. The limit is {MAX_UPLOAD_BYTES // (1024 * 1024)}MB.",
        )

    _prune_jobs()
    document_id = str(uuid.uuid4())
    _set_job(document_id, current_user["user_id"], status="queued")

    background_tasks.add_task(
        process_upload_in_background,
        content,
        filename,
        org_id,
        document_id,
        current_user["token"],
        current_user["user_id"],
    )

    return {
        "status": "processing",
        "document_id": document_id,
        "filename": filename,
        "message": "Upload accepted. Processing in the background.",
    }
