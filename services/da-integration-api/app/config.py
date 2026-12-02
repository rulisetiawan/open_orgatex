import os

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql+psycopg2://postgres:sensorSMM!@192.168.100.30:5433/pt_smm_jetflow",
)
API_KEY = os.getenv("ORGATEX_API_KEY", "otx-sec-key-777")
PORT = int(os.getenv("PORT", "8790"))
SERVICE_NAME = os.getenv("SERVICE_NAME", "DA-TEX Integration API")
SERVICE_VERSION = "1.0.0"
