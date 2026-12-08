# Kamus Alarm & Intervensi Operator (Jetflow / SETEX)

## Alarm 1916 & STEP_SKIP_FORWARD
- `STEP_SKIP_FORWARD` dengan kode `alarm 1916` menandakan operator melakukan skip step secara manual dari HMI/kontroler.
- Contoh step yang sering di-skip: `Check`, `No Operation`, `Check pH`, `Sample`.
- Risiko jika step `Check pH` atau `Sample` di-skip: kualitas warna/pH tidak terverifikasi sesuai resep dan berpotensi menyebabkan *re-dyeing* atau pemborosan air bilas.
- Tindakan: periksa alasan operator melakukan skip di shift terkait; pastikan skip hanya dilakukan jika sudah ada konfirmasi lab/supervisor.

## Setpoint Override & Step Repeat
- `setpoint_overrides` terjadi ketika operator mengubah target suhu/waktu secara manual saat batch berjalan (misalnya menaikkan delta +15°C atau +20°C).
- `total_step_repeats` menandakan ada step yang diulang, yang otomatis menambah total durasi batch serta konsumsi air/steam.
- Tindakan: verifikasi apakah override diperlukan karena kain berbeda berat/ketebalan atau karena kendala pemanasan mesin.
