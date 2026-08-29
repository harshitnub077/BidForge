import sys

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

from core.config import settings
from core.telemetry import init_telemetry
from routers import billing, dashboard, export, proposal, rfp

init_telemetry()

# 100 requests/minute per IP.
limiter = Limiter(key_func=get_remote_address, default_limits=["100/minute"])

app = FastAPI(title=settings.PROJECT_NAME)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    """Log validation failures with enough detail to debug, without leaking them.

    Echoing the raw request body back to the caller is fine on a laptop and a
    disclosure risk in production, so the body goes to the log either way and
    into the response only in debug mode.
    """
    errors = exc.errors()
    body = await request.body()
    print(
        f"Validation error on {request.method} {request.url.path}: {errors}\n"
        f"Body: {body[:4000]!r}",
        file=sys.stderr,
    )
    content: dict = {"detail": errors}
    if settings.DEBUG:
        content["body"] = body.decode("utf-8", "replace")[:4000]
    return JSONResponse(status_code=422, content=content)


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    # The export endpoints report diagram and section counts in headers; without
    # this the browser cannot read them, nor the download filename.
    expose_headers=[
        "Content-Disposition",
        "X-BidForge-Diagrams",
        "X-BidForge-Sections",
    ],
)


@app.get("/")
def read_root():
    return {
        "message": "BidForge API is running",
        "ai_provider": settings.AI_PROVIDER,
    }


@app.get("/health")
def health_check():
    """Readiness detail the studio uses to disable features it cannot support."""
    from services.ai_layer import ai_service

    pdf_ready = True
    try:
        import weasyprint  # noqa: F401
    except Exception:
        pdf_ready = False

    docx_ready = True
    try:
        import docx  # noqa: F401
    except Exception:
        docx_ready = False

    return {
        "status": "ok",
        "generation": bool(settings.GROQ_API_KEY),
        "embeddings": ai_service.embeddings_available(),
        "export_pdf": pdf_ready,
        "export_docx": docx_ready,
    }


app.include_router(rfp.router)
app.include_router(proposal.router)
app.include_router(billing.router)
app.include_router(dashboard.router)
app.include_router(export.router)
