# DA-TEX Integration API (`da-integration-api`)

Service FastAPI + Uvicorn terpisah untuk integrasi antar-divisi / sistem pihak ketiga (ERP, Recipe, Planning, dll.).

## Menjalankan dengan Docker Compose

```bash
cd services/da-integration-api
docker compose up -d --build
```

- **Base URL:** `http://<IP_SERVER>:8790`
- **Swagger UI:** `http://<IP_SERVER>:8790/docs`
- **Healthcheck:** `GET /health`

## Endpoint Batch Planning

- `POST /api/v1/batches/import` (alias: `/api/v1/thirdparty/batches/import`, `/api/BatchService/ImportBatches`)
- `GET /api/v1/batches`
- `GET /api/v1/batches/{dyelot}`

Header autentikasi:
- `X-API-Key: otx-sec-key-777` (ubah lewat env `ORGATEX_API_KEY`, atau isi `none` untuk menonaktifkan).

## Menambah Endpoint Baru

1. Buat file router baru di `app/routes/`, misalnya `app/routes/recipes.py`.
2. Daftarkan di `app/main.py` dengan `app.include_router(...)`.
3. Rebuild container: `docker compose up -d --build`.
