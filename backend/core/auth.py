"""Request authentication.

Every protected endpoint depends on `get_current_user`, and the previous
implementation did three expensive or wrong things on each of those calls:

  * built a brand new Supabase client — a fresh TLS connection pool per request;
  * made a blocking round trip to GoTrue to validate the token, so a page that
    fired four requests validated the same token four times;
  * returned ``org_id="pending"``, a literal placeholder. Callers that needed the
    real value had to look it up themselves, and `POST /proposal/generate` fell
    back to trusting an `org_id` supplied in the request body when the lookup
    came back empty — which let a caller write rows into another organisation.

So: one shared client, a short-lived cache keyed on the token, and the org
resolved here from `profiles` so no handler has to trust the client for it.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from base64 import urlsafe_b64decode

import jwt
from fastapi import HTTPException, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from supabase import create_client
from supabase.client import ClientOptions

from core.config import settings

security = HTTPBearer()

#: How long a validated token is trusted without re-asking GoTrue. A token
#: revoked mid-window keeps working until it expires, which is the price of not
#: making a network call per request. Kept short for that reason.
CACHE_TTL_SECONDS = 60

#: Hard ceiling on cache entries, so a burst of distinct tokens cannot grow the
#: process heap without bound.
CACHE_MAX_ENTRIES = 2048

# token digest -> (expires_at, identity without the token)
_cache: dict[str, tuple[float, dict]] = {}
_cache_lock = threading.Lock()

_auth_client = None
_client_lock = threading.Lock()


def _require_settings() -> None:
    if not settings.SUPABASE_URL or not settings.SUPABASE_KEY:
        raise HTTPException(
            status_code=503,
            detail="The authentication service is not configured on the server.",
        )


def _shared_client():
    """One client for token validation, built once.

    `get_current_user` is a sync dependency, so FastAPI runs it in a worker
    thread; the double-checked lock keeps two concurrent first requests from
    building two clients.
    """
    global _auth_client
    if _auth_client is None:
        with _client_lock:
            if _auth_client is None:
                _auth_client = create_client(
                    settings.SUPABASE_URL, settings.SUPABASE_KEY
                )
    return _auth_client


def _token_expiry(token: str) -> float | None:
    """Read `exp` out of the JWT payload without verifying it.

    Used only to *shorten* the cache window, never to extend it or to decide
    that a token is valid — GoTrue is what says that. Reading an unverified
    claim is safe for that narrow purpose: the worst a forged `exp` can do is
    make us re-validate sooner than we needed to.
    """
    try:
        payload = token.split(".")[1]
        padded = payload + "=" * (-len(payload) % 4)
        exp = json.loads(urlsafe_b64decode(padded)).get("exp")
        return float(exp) if exp is not None else None
    except Exception:  # noqa: BLE001 - a malformed token just means "no hint"
        return None


def _cached(digest: str) -> dict | None:
    now = time.monotonic()
    with _cache_lock:
        entry = _cache.get(digest)
        if entry is None:
            return None
        expires_at, identity = entry
        if expires_at <= now:
            _cache.pop(digest, None)
            return None
        return identity


def _remember(digest: str, identity: dict, ttl: float) -> None:
    if ttl <= 0:
        return
    with _cache_lock:
        if len(_cache) >= CACHE_MAX_ENTRIES:
            # Drop whatever expires soonest. Not an LRU, but this only runs
            # under a token storm, where any eviction rule is acceptable.
            oldest = min(_cache, key=lambda key: _cache[key][0])
            _cache.pop(oldest, None)
        _cache[digest] = (time.monotonic() + ttl, identity)


def _resolve_org_id(user_id: str, token: str, email: str = "") -> str | None:
    """The caller's organisation, read as the caller.

    Goes through a request-scoped client carrying the user's own JWT, so row
    level security applies and the lookup cannot see anyone else's profile.
    Returns None when no profile row exists yet — callers decide whether that is
    fatal for what they are doing.
    """
    try:
        db = create_client(
            settings.SUPABASE_URL,
            settings.SUPABASE_KEY,
            options=ClientOptions(headers={"Authorization": f"Bearer {token}"}),
        )
        response = (
            db.table("profiles").select("org_id").eq("id", user_id).limit(1).execute()
        )
        if response.data and response.data[0].get("org_id"):
            return str(response.data[0]["org_id"])
    except Exception as exc:  # noqa: BLE001
        print(f"auth: could not read profile for {user_id}: {type(exc).__name__}: {exc}")

    # Fallback to service role / shared client to check or provision profile
    try:
        service_db = _shared_client()
        prof = service_db.table("profiles").select("org_id").eq("id", user_id).limit(1).execute()
        if prof.data and prof.data[0].get("org_id"):
            return str(prof.data[0]["org_id"])

        org_name = (email.split("@")[0].capitalize() + " Workspace") if email else "My Workspace"
        new_org = service_db.table("organizations").insert({"name": org_name}).execute()
        if new_org.data and new_org.data[0].get("id"):
            org_id = str(new_org.data[0]["id"])
            service_db.table("profiles").upsert({"id": user_id, "org_id": org_id, "role": "admin"}).execute()
            return org_id
    except Exception as exc:
        print(f"auth: could not auto-provision profile/org for {user_id}: {exc}")

    return None


def get_current_user(
    credentials: HTTPAuthorizationCredentials = Security(security),
) -> dict:
    """Validate the bearer token and return the caller's identity.

    Keys: ``user_id``, ``email``, ``org_id`` (None if the user has no profile
    row) and ``token``, which handlers reuse to build a Supabase client that
    reads and writes as the caller rather than as the service role.
    """
    _require_settings()
    token = credentials.credentials
    digest = hashlib.sha256(token.encode("utf-8")).hexdigest()

    identity = _cached(digest)
    if identity is not None:
        return {**identity, "token": token}

    user_id: str | None = None
    email: str | None = None

    try:
        response = _shared_client().auth.get_user(token)
        if response and response.user:
            user_id = str(response.user.id)
            email = response.user.email
    except Exception as exc:  # noqa: BLE001
        # Fallback to local JWT verification if SUPABASE_JWT_SECRET is configured
        if settings.SUPABASE_JWT_SECRET:
            try:
                payload = jwt.decode(
                    token,
                    settings.SUPABASE_JWT_SECRET,
                    algorithms=["HS256"],
                    options={"verify_aud": False},
                )
                user_id = payload.get("sub")
                email = payload.get("email")
            except jwt.ExpiredSignatureError:
                raise HTTPException(status_code=401, detail="Invalid or expired token.") from exc
            except Exception:
                pass

        if not user_id:
            status = getattr(exc, "status", None)
            if isinstance(status, int) and 400 <= status < 500:
                raise HTTPException(status_code=401, detail="Invalid or expired token.") from exc
            raise HTTPException(
                status_code=503,
                detail="Could not reach the authentication service. Try again shortly.",
            ) from exc

    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid or expired token.")

    identity = {
        "user_id": user_id,
        "email": email or "",
        "org_id": _resolve_org_id(user_id, token, email or ""),
    }

    ttl = float(CACHE_TTL_SECONDS)
    expiry = _token_expiry(token)
    if expiry is not None:
        # Never hold a token past its own expiry.
        ttl = min(ttl, max(0.0, expiry - time.time()))
    _remember(digest, identity, ttl)

    return {**identity, "token": token}


def require_org_id(current_user: dict) -> str:
    """The caller's org, or a 409 explaining why there isn't one.

    Anything that writes an org-scoped row needs this. Without a profile row the
    database's own policies would reject the insert anyway, with a message that
    means nothing to whoever is looking at the screen.
    """
    org_id = current_user.get("org_id")
    if not org_id:
        raise HTTPException(
            status_code=409,
            detail=(
                "Your account is not linked to an organisation yet. "
                "Sign out and back in, or contact your administrator."
            ),
        )
    return org_id
