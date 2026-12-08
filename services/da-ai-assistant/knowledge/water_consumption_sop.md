# SOP Konsumsi Air & Utilitas Pencelupan

## Sumber Pengukuran Air
- `WATER_INLET.COUNTER_PV` (flowmeter inlet) merupakan acuan utama total air masuk aktual (dalam Liter) apabila kolom `batch_consumptions.water_liters` belum terisi.
- `MAIN_TANK.QUANTITY_L_PV` menghitung total akumulasi pengisian tangki utama (termasuk sirkulasi/isi ulang antar step), sehingga nilainya biasanya lebih besar dari 1x *bath volume* (`fabric_weight_kg * liquor_ratio`).

## Anomali Pemborosan Air
- Jika selisih pemakaian air aktual terhadap target resep (`diff_percent`) melebihi `+15%`, status dikategorikan **BOROS / MELEBIHI TARGET** (`Water Consumption Anomaly`).
- Penyebab umum pemborosan air: pengulangan step cuci/bilas, level air berlebih saat pengisian manual, kebocoran drain/overflow valve, atau perubahan liquor ratio di lapangan.
- Tindakan: bandingkan `air per kg kain (L/kg)` terhadap batch lain dengan `recipe_code` dan `fabric_type` yang sama; periksa drain valve dan kalibrasi flowmeter `COUNTER_PV`.
