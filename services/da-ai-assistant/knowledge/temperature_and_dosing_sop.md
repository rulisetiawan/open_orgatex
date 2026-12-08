# SOP Suhu & Durasi Step Pencelupan (Jetflow / SETEX)

## Deviasi Suhu (Setpoint vs Actual / PV vs SP)
- Batas toleransi normal selisih `|PV - SP|` adalah `<= 2.0 °C` pada fase *hold* (stabil).
- Deviasi `> 3.0 °C` dikategorikan sebagai anomali suhu (`Temperature Deviation`).
- *Overshoot* (suhu aktual melebihi setpoint) berisiko merusak kestabilan zat warna/kain; *undershoot* membuat proses fiksasi warna tidak optimal atau durasi pemanasan molor.
- Kemungkinan penyebab teknis: [PERLU VERIFIKASI TIM TEKNIK] steam control valve lambat merespons, tekanan steam boiler turun, atau sensor PT100 T1/T2 perlu kalibrasi.

## Step Molor (Step Overrun)
- Step seperti `Dosing Progression` (penambahan garam/alkali/peroxide) dan `Inject` sering mengalami molor jika laju pengisian/dosing lambat atau menunggu konfirmasi manual.
- Step `Check pH` atau `Sample` yang molor (>10 menit dari rencana) umumnya disebabkan oleh waktu tunggu hasil cek lab/operator.
- Tindakan: cek tekanan/aliran dosing pump, valve transfer dari *service tank* ke *main tank*, serta koordinasi waktu pengambilan sampel.
