from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
import sys

def add_exception_handler(app):
    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(request: Request, exc: RequestValidationError):
        body = await request.body()
        print(f"Validation error: {exc.errors()}\nBody: {body}", file=sys.stderr)
        return JSONResponse(
            status_code=422,
            content={"detail": exc.errors(), "body": body.decode("utf-8", "replace")},
        )
