"""
Synchronous AI helpers.

Generation runs on Groq. Groq exposes no embeddings endpoint, so embeddings run on
Gemini's `text-embedding-004`, which is natively 768-dimensional and therefore
matches `documents.embedding vector(768)` in the schema without truncation.

When no embedding provider is configured this returns an empty list rather than a
zero vector. A zero vector is not a neutral value -- it has undefined cosine
similarity against everything, so `match_documents` returns arbitrary rows and the
proposal gets built on irrelevant context. An empty list makes callers skip
retrieval, which is the honest behaviour.
"""

from __future__ import annotations

import json
import re
import time
from typing import Optional

from core.config import settings
from groq import Groq

GENERATION_MODEL = "openai/gpt-oss-120b"
FALLBACK_MODEL = "openai/gpt-oss-20b"
EMBEDDING_MODEL = "gemini-embedding-2"
EMBEDDING_DIMS = 768
MAX_EMBED_CHARS = 8_000


class AILayer:
    def __init__(self) -> None:
        self.client: Optional[Groq] = None
        if settings.GROQ_API_KEY:
            self.client = Groq(api_key=settings.GROQ_API_KEY)
        else:
            print("WARNING: GROQ_API_KEY not set. AI generation will be mocked.")

        self._embed_client = None
        self._embed_broken = False
        if not settings.GEMINI_API_KEY:
            print("WARNING: GEMINI_API_KEY not set. Semantic search will be disabled.")

    # ── Embeddings ───────────────────────────────────────────────────────────

    def _get_embed_client(self):
        if self._embed_client is not None or self._embed_broken:
            return self._embed_client
        if not settings.GEMINI_API_KEY:
            self._embed_broken = True
            return None
        try:
            from google import genai

            self._embed_client = genai.Client(api_key=settings.GEMINI_API_KEY)
        except Exception as exc:
            print(f"Embedding client unavailable ({type(exc).__name__}). Semantic search disabled.")
            self._embed_broken = True
        return self._embed_client

    def embeddings_available(self) -> bool:
        return self._get_embed_client() is not None

    def generate_embeddings(self, texts: list[str]) -> list[list[float]]:
        """Embed a batch of texts. Returns [] for the whole batch on failure.

        Batching matters: the ingestion path used to sleep four seconds between
        single-chunk calls to stay under the rate limit, which made a 60-chunk
        document take four minutes.
        """
        client = self._get_embed_client()
        payload = [(t or "")[:MAX_EMBED_CHARS] for t in texts if (t or "").strip()]
        if not client or not payload:
            return []

        try:
            from google.genai import types
            response = client.models.embed_content(
                model=EMBEDDING_MODEL, 
                contents=payload,
                config=types.EmbedContentConfig(output_dimensionality=EMBEDDING_DIMS)
            )
            vectors = [list(e.values) for e in (response.embeddings or [])]
        except Exception as exc:
            if "429" in str(exc) or "RESOURCE_EXHAUSTED" in str(exc):
                print("Embedding quota exhausted. Skipping semantic indexing for this batch.")
            else:
                print(f"Embedding error: {type(exc).__name__}: {exc}")
            return []

        # A dimension mismatch would be silently accepted by Postgres only to fail
        # at query time, so reject it here where the cause is still obvious.
        good = [v for v in vectors if len(v) == EMBEDDING_DIMS]
        if len(good) != len(vectors):
            print(f"Discarded {len(vectors) - len(good)} embeddings with unexpected dimensions.")
        return good

    def generate_embedding(self, text: str) -> list[float]:
        """Embed a single text. Returns [] when embeddings are unavailable."""
        vectors = self.generate_embeddings([text])
        return vectors[0] if vectors else []

    # ── Generation ───────────────────────────────────────────────────────────

    def generate_text(self, prompt: str, system: str = "", org_id: str = "") -> str:
        if not self.client:
            return f"[Mock Output] No GROQ_API_KEY set. Org: {org_id}"

        models_to_try = [GENERATION_MODEL, FALLBACK_MODEL]
        last_error = ""

        for current_model in models_to_try:
            for attempt in range(2):
                try:
                    response = self.client.chat.completions.create(
                        model=current_model,
                        messages=[
                            {
                                "role": "system",
                                "content": system
                                or "You are BidForge, an expert B2B proposal writer. Be specific and never invent facts.",
                            },
                            {"role": "user", "content": prompt},
                        ],
                        temperature=0.7,
                        max_tokens=2048,
                    )
                    return response.choices[0].message.content or ""
                except Exception as exc:
                    last_error = str(exc)
                    if "429" in last_error or "RESOURCE_EXHAUSTED" in last_error or "rate_limit" in last_error.lower():
                        # Failover immediately to lighter fallback model
                        break
                    if "503" in last_error and attempt < 1:
                        time.sleep(1)
                        continue
                    break

        return f"Error during AI generation: {last_error}"

    # ── Structured extraction ────────────────────────────────────────────────

    def extract_rfp_metadata(self, document_text: str) -> dict:
        """Pull bid metadata out of an uploaded RFP.

        Inference is clearly separated from extraction: fields the document does
        not state come back under `inferred` so the UI can mark them as
        suggestions rather than presenting a guessed budget as the client's.
        """
        if not self.client:
            return {}

        prompt = f"""Analyse this RFP and return a strict JSON object.

Extract what the document actually says. Where it says nothing, make a
professional recommendation instead and list that field name in "inferred".

Keys:
- client_name: the organisation requesting the proposal
- industry: their sector
- rfp_title: the title or subject
- deal_size: the stated budget. If absent, estimate a realistic range from scope.
- pain_points: comma-separated core challenges
- compliance_reqs: comma-separated compliance and security requirements. If none
  are stated, recommend the standard certifications for their sector.
- differentiators: three specific capabilities worth leading with, given the pain points
- case_studies: one or two types of past work that would prove competence here.
  Describe the type of engagement -- never invent a customer name.
- inferred: array of the key names above whose value you recommended rather than extracted

RFP text:
{document_text[:60_000]}"""

        try:
            response = self.client.chat.completions.create(
                model=GENERATION_MODEL,
                messages=[{"role": "user", "content": prompt}],
                temperature=0.3,
                response_format={"type": "json_object"},
            )
            raw = (response.choices[0].message.content or "").strip()
        except Exception as exc:
            if "429" in str(exc) or "RESOURCE_EXHAUSTED" in str(exc):
                print("Extraction quota exhausted. Failing fast to keep the upload responsive.")
            else:
                print(f"Extraction error: {type(exc).__name__}: {exc}")
            return {}

        parsed = self._loose_json(raw)
        if not parsed:
            print("Extraction returned unparseable JSON.")
            return {}

        # Normalise: the frontend expects strings, not lists.
        for key, value in list(parsed.items()):
            if key == "inferred":
                continue
            if isinstance(value, list):
                parsed[key] = ", ".join(str(v) for v in value)
            elif value is None:
                parsed[key] = ""
            elif not isinstance(value, str):
                parsed[key] = str(value)
        if not isinstance(parsed.get("inferred"), list):
            parsed["inferred"] = []
        return parsed

    @staticmethod
    def _loose_json(raw: str) -> Optional[dict]:
        if not raw:
            return None
        text = re.sub(r"^```(?:json)?\s*", "", raw.strip())
        text = re.sub(r"\s*```$", "", text)
        try:
            parsed = json.loads(text)
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            pass
        start, end = text.find("{"), text.rfind("}")
        if start != -1 and end > start:
            try:
                parsed = json.loads(text[start : end + 1])
                return parsed if isinstance(parsed, dict) else None
            except json.JSONDecodeError:
                return None
        return None


ai_service = AILayer()
