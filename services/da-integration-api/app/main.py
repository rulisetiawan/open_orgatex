from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import SERVICE_NAME, SERVICE_VERSION
from .database import Base, engine, ensure_batch_header_columns
from .routes import planning_import


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(bind=engine)
    ensure_batch_header_columns()
    yield


app = FastAPI(
    title=SERVICE_NAME,
    version=SERVICE_VERSION,
    description=(
        "Dedicated FastAPI microservice for third-party / cross-division integration "
        "(Batch Planning Import, Machine OrgaTEX ID resolution, etc.).\n\n"
        "Klik tombol **Authorize** di kanan atas dan masukkan `X-API-Key` sebelum mencoba endpoint `/api/...`."
    ),
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
    swagger_ui_parameters={"persistAuthorization": True, "displayRequestDuration": True},
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health", tags=["System"])
def health():
    return {
        "status": "ok",
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
    }


app.include_router(planning_import.router)
