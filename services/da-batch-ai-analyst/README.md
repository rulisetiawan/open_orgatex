# DA-Batch-AI-Analyst (Rust + Local Ollama)

Service CLI **read-only** berbasis Rust + AI Lokal (`Ollama`) untuk menganalisis data produksi per batch tanpa mengganggu proses produksi yang sedang berjalan.

## Fitur Analisis
1. **`pt_smm_scada.batch_process_run.payload_json`**: membedah `program`, `batch_info`, `repeated_steps`, `operator_timeline`, `setpoint_overrides`, dan `batch_summary`.
2. **Setpoint vs Actual**: membandingkan `temp_sp` vs `temp_pv` (dan sensor `temp_pt100_t2`) dari `datalog_cyclic_records` per step dan keseluruhan batch.
3. **Perbedaan Waktu & Penyebabnya**: membandingkan durasi aktual vs estimasi resep, serta mengkorelasikan selisih waktu dengan `operator_interventions`, `repeated_steps`, dan `datalog_alarms`.
4. **Konsumsi Air**: membandingkan `water_liters` aktual (`batch_consumptions` & `batch_summary.WaterL`) dengan target (`batch_headers.total_water_l` / `fabric_weight_kg * liquor_ratio`).
5. **Perbandingan Data Bermasalah**: mendeteksi deviasi suhu tinggi, selisih sensor, alarm, intervensi, dan ketidaksesuaian antar tabel.

## Cara Menjalankan (Docker Compose: Lokal vs Server)

- **Mode Server (Ollama `http://192.168.100.82:11434`)**:
  ```powershell
  cd services\da-batch-ai-analyst
  docker compose -f docker-compose.server.yml run --rm da-batch-ai-analyst --batch <NOMOR_BATCH> --save
  ```

- **Mode Lokal (Ollama di host Windows `http://host.docker.internal:11434`)**:
  *(Pastikan Ollama lokal mendengarkan `0.0.0.0:11434`, misalnya dengan env `OLLAMA_HOST=0.0.0.0:11434`.)*
  ```powershell
  cd services\da-batch-ai-analyst
  docker compose run --rm da-batch-ai-analyst --batch <NOMOR_BATCH> --save
  ```

- **Mode CLI / Override Dinamis**:
  Tanpa `OLLAMA_URL`, aplikasi mengecek `/api/tags` sesuai urutan di `config.yaml` (`192.168.100.82:11434` -> `host.docker.internal:11434` -> `localhost:11434`) dan memilih model yang tersedia. Bisa juga dioverride lewat `--ollama-url` / `--ollama-model`.

2. Build image Docker (sekaligus menjalankan `cargo test`):
   ```powershell
   cd services\da-batch-ai-analyst
   docker build -t da-batch-ai-analyst:0.1.0 .
   ```

3. Jalankan analisis per batch:
   - **Mode lengkap (Rust + AI Lokal):**
     ```powershell
     docker run --rm --add-host=host.docker.internal:host-gateway -v ${PWD}/config.yaml:/app/config.yaml:ro -v ${PWD}/reports:/app/reports da-batch-ai-analyst:0.1.0 --batch <NOMOR_BATCH> --save
     ```
   - **Mode hitungan Rust saja (tanpa memanggil AI):**
     ```powershell
     docker run --rm -v ${PWD}/config.yaml:/app/config.yaml:ro da-batch-ai-analyst:0.1.0 --batch <NOMOR_BATCH> --no-ai
     ```
