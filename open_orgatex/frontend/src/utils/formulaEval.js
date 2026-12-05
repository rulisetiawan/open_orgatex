/**
 * Client-side Safe Formula Evaluator (No eval / No new Function)
 * Mirrors backend `formula_engine.py` for 0ms real-time simulator & batch preview.
 */

export const FABRIC_TYPE_OPTIONS = [
  'COTTON', 'POLYESTER', 'TC', 'CVC', 'RAYON', 'SPANDEX', 'NYLON', 'T/R', 'LINEN', 'WOOL'
];

export const COLOR_SHADE_OPTIONS = [
  'PUTIH', 'MUDA', 'SEDANG', 'TUA', 'HITAM'
];

export const DYE_TYPE_OPTIONS = [
  'REACTIVE', 'DISPERSE', 'DOUBLE', 'DIRECT', 'ACID', 'VAT'
];

export const DEFAULT_BATCH_VARIABLES = [
  { key: 'fabric_weight_kg', label: 'Berat Kain', type: 'number', unit: 'kg', group: 'Fisik & Kapasitas', sample: 350, description: 'Total berat kering kain dalam satu batch/dyelot (kg).' },
  { key: 'liquor_ratio', label: 'Liquor Ratio', type: 'number', unit: '1:x', group: 'Fisik & Kapasitas', sample: 8, description: 'Rasio perbandingan air terhadap berat kain (mis. 8 berarti 1:8).' },
  { key: 'total_water_l', label: 'Total Air (Otomatis)', type: 'number', unit: 'L', group: 'Fisik & Kapasitas', sample: 2800, description: 'Volume air total hasil perkalian Berat Kain × Liquor Ratio (Liter).' },
  { key: 'fabric_length', label: 'Panjang Kain', type: 'number', unit: 'm', group: 'Fisik & Kapasitas', sample: 200, description: 'Total panjang kain dalam meter pada batch berjalan.' },
  { key: 'fabric_gsm', label: 'Gramasi Kain (GSM)', type: 'number', unit: 'g/m²', group: 'Fisik & Kapasitas', sample: 180, description: 'Berat kain per meter persegi (gram/m²).' },
  { key: 'chamber_count', label: 'Jumlah Rope / Chamber', type: 'number', unit: 'pcs', group: 'Fisik & Kapasitas', sample: 2, description: 'Jumlah lubang/rope kain yang terisi pada mesin jet dyeing.' },
  { key: 'machine_capacity_kg', label: 'Kapasitas Mesin', type: 'number', unit: 'kg', group: 'Config Mesin (MACHCONF)', sample: 350, description: 'Kapasitas beban maksimal mesin dari konfigurasi MACHCONF.' },
  { key: 'load_percent', label: 'Persen Beban Mesin', type: 'number', unit: '%', group: 'Fisik & Kapasitas', sample: 100, description: 'Persentase utilisasi kapasitas mesin: (Berat Kain / Kapasitas Mesin) × 100%.' },
  { key: 'machine_min_load_kg', label: 'Beban Min Mesin', type: 'number', unit: 'kg', group: 'Config Mesin (MACHCONF)', sample: 150, description: 'Batas beban minimal mesin agar sirkulasi kain tetap aman.' },
  { key: 'machine_min_fill_l', label: 'Air Min Mesin', type: 'number', unit: 'L', group: 'Config Mesin (MACHCONF)', sample: 500, description: 'Volume air minimal yang dibutuhkan pompa sirkulasi mesin.' },
  { key: 'machine_max_fill_l', label: 'Air Maks Mesin', type: 'number', unit: 'L', group: 'Config Mesin (MACHCONF)', sample: 6000, description: 'Kapasitas volume air maksimal bejana mesin.' },
  { key: 'machine_max_liquor_ratio', label: 'LR Maks Mesin', type: 'number', unit: '1:x', group: 'Config Mesin (MACHCONF)', sample: 9, description: 'Batas Liquor Ratio maksimal yang diizinkan pada mesin.' },
  { key: 'machine_max_temp_c', label: 'Suhu Maks Mesin', type: 'number', unit: '°C', group: 'Config Mesin (MACHCONF)', sample: 135, description: 'Batas suhu operasional maksimal mesin (°C).' },
  { key: 'machine_winch_max_speed', label: 'Winch Maks Mesin', type: 'number', unit: 'm/min', group: 'Config Mesin (MACHCONF)', sample: 350, description: 'Kecepatan putar reel/winch maksimal mesin (m/menit).' },
  { key: 'machine_max_pressure_bar', label: 'Tekanan Maks Mesin', type: 'number', unit: 'bar', group: 'Config Mesin (MACHCONF)', sample: 3, description: 'Tekanan nozzle/bejana maksimal mesin (bar).' },
  { key: 'machine_seam_count', label: 'Jumlah Tube / Seam', type: 'number', unit: 'pcs', group: 'Config Mesin (MACHCONF)', sample: 2, description: 'Jumlah tube/chamber fisik yang dimiliki mesin.' },
  { key: 'machine_dt1_max_l', label: 'Kapasitas DT1', type: 'number', unit: 'L', group: 'Config Mesin (MACHCONF)', sample: 450, description: 'Kapasitas maksimal Dosing Tank 1 (Liter).' },
  { key: 'machine_dt2_max_l', label: 'Kapasitas DT2', type: 'number', unit: 'L', group: 'Config Mesin (MACHCONF)', sample: 450, description: 'Kapasitas maksimal Dosing Tank 2 (Liter).' },
  { key: 'machine_st1_max_l', label: 'Kapasitas Stock Tank', type: 'number', unit: 'L', group: 'Config Mesin (MACHCONF)', sample: 3000, description: 'Kapasitas maksimal Stock/Preparation Tank (Liter).' },
  { key: 'machine_tanks_count', label: 'Jumlah Tangki Mesin', type: 'number', unit: 'pcs', group: 'Config Mesin (MACHCONF)', sample: 3, description: 'Total jumlah tangki pembantu yang terpasang pada mesin.' },
  { key: 'fabric_type', label: 'Jenis Kain / Serat', type: 'select', unit: '', group: 'Kain, Warna & Proses', sample: 'COTTON', options: FABRIC_TYPE_OPTIONS, description: 'Kategori serat kain (COTTON, POLYESTER, TC, CVC, dll).' },
  { key: 'color_shade', label: 'Kedalaman Warna (Shade)', type: 'select', unit: '', group: 'Kain, Warna & Proses', sample: 'TUA', options: COLOR_SHADE_OPTIONS, description: 'Tingkat kepekatan warna (PUTIH, MUDA, SEDANG, TUA, HITAM).' },
  { key: 'dye_type', label: 'Jenis Zat Warna', type: 'select', unit: '', group: 'Kain, Warna & Proses', sample: 'REACTIVE', options: DYE_TYPE_OPTIONS, description: 'Kelas zat warna yang digunakan (REACTIVE, DISPERSE, DOUBLE, dll).' },
  { key: 'redye', label: 'Status Redye (Celup Ulang)', type: 'select', unit: '', group: 'Kain, Warna & Proses', sample: '0', options: ['0', '1'], option_labels: { '0': 'Normal (0)', '1': 'Redye / Celup Ulang (1)' }, description: 'Penanda apakah batch merupakan celup ulang (1) atau proses normal (0).' },
  { key: 'article', label: 'Artikel Kain', type: 'text', unit: '', group: 'Kain, Warna & Proses', sample: 'CM 30S RIB 100% Cotton', description: 'Kode/nama artikel kain dari ERP/planning.' },
  { key: 'color_name', label: 'Nama Warna', type: 'text', unit: '', group: 'Kain, Warna & Proses', sample: 'UNGU TUA', description: 'Deskripsi nama warna pada kartu batch.' },
  { key: 'color_code', label: 'Kode Warna', type: 'text', unit: '', group: 'Kain, Warna & Proses', sample: '1650159', description: 'Kode referensi warna dari laboratorium/resep.' },
  { key: 'customer', label: 'Customer', type: 'text', unit: '', group: 'Kain, Warna & Proses', sample: 'PT. SMM JETFLOW', description: 'Nama pelanggan pemilik order batch.' },
  { key: 'batch_no', label: 'Nomor Dyelot / Batch', type: 'text', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 'DL-2026-001', description: 'Nomor unik identifikasi dyelot/batch.' },
  { key: 'program_no', label: 'Nomor Program Secom', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 1, description: 'Nomor program mesin pada controller SETEX Secom.' },
  { key: 'procedure_no', label: 'Procedure No', type: 'text', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 'REACTIVE COTTON 60C', description: 'Nama/nomor prosedur standar di OrgaTEX.' },
  { key: 'note1', label: 'Note1 (List No Data)', type: 'text', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 'LOT-001A,LOT-001B', description: 'Catatan tambahan / daftar lot pada header batch.' },
  { key: 'color_rgb', label: 'Warna COLORREF (4-Byte RGB)', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 8388736, description: 'Nilai integer 4-byte COLORREF warna untuk tampilan HMI.' },
  { key: 'redye_count', label: 'Redye (Celupan Ke-)', type: 'number', unit: 'x', group: 'Parameter Resep & OrgaTEX', sample: 0, description: 'Jumlah pengulangan celup pada batch ini (0 = pertama).' },
  { key: 'import_state', label: 'ImportState', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 4, description: 'Status impor batch pada integrasi OrgaTEX.' },
  { key: 'type_of_procedure_no', label: 'TypeOfProcedureNo', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 1, description: 'Kode tipe prosedur OrgaTEX.' },
  { key: 'process_type_1', label: 'ProcessType1 (Tipe Proses)', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 1, description: 'Klasifikasi tipe proses utama (ProcessType1).' },
  { key: 'process_type_2', label: 'ProcessType2 (Tipe Order)', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 1, description: 'Klasifikasi tipe order/proses sekunder (ProcessType2).' },
  { key: 'parameter_11', label: 'Parameter11 (Cycle Time)', type: 'number', unit: 'min', group: 'Parameter Resep & OrgaTEX', sample: 2, description: 'Parameter11 OrgaTEX: waktu siklus kain (menit).' },
  { key: 'parameter_15', label: 'Parameter15 (Soda Addition)', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 0, description: 'Parameter15 OrgaTEX: faktor/penambahan soda.' },
  { key: 'parameter_16', label: 'Parameter16 (Salt Addition)', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 0, description: 'Parameter16 OrgaTEX: faktor/penambahan garam.' },
  { key: 'parameter_17', label: 'Parameter17 (Dye Addition)', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 0, description: 'Parameter17 OrgaTEX: faktor/penambahan zat warna.' },
  { key: 'parameter_18', label: 'Parameter18 (Water Addition)', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 0, description: 'Parameter18 OrgaTEX: faktor/penambahan air.' },
  { key: 'parameter_20', label: 'Parameter20 (Fabric Width)', type: 'number', unit: '', group: 'Parameter Resep & OrgaTEX', sample: 6, description: 'Parameter20 OrgaTEX: lebar/faktor kain.' },
];

export const NUMERIC_VAR_KEYS = new Set(
  DEFAULT_BATCH_VARIABLES.filter((v) => v.type === 'number').map((v) => v.key)
);

export const NUMERIC_OPERATORS = [
  { value: '>', label: 'Lebih besar dari (>)' },
  { value: '>=', label: 'Lebih besar / sama (≥)' },
  { value: '<', label: 'Lebih kecil dari (<)' },
  { value: '<=', label: 'Lebih kecil / sama (≤)' },
  { value: '==', label: 'Sama dengan (=)' },
  { value: '!=', label: 'Tidak sama (≠)' },
  { value: 'between', label: 'Antara (Min .. Maks)' },
];

export const TEXT_OPERATORS = [
  { value: 'equals', label: 'Sama dengan (=)' },
  { value: 'not_equals', label: 'Tidak sama (≠)' },
  { value: 'contains', label: 'Mengandung kata' },
  { value: 'contains_not_first', label: 'Mengandung (bukan di awal)' },
  { value: 'not_contains', label: 'Tidak mengandung' },
  { value: 'starts_with', label: 'Diawali dengan' },
  { value: 'in', label: 'Salah satu dari (koma)' },
];

const toNum = (v, def = 0) => {
  if (v === null || v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
};

export function buildBatchContextClient(raw = {}) {
  const weight = toNum(raw.fabric_weight_kg, 350);
  const lr = toNum(raw.liquor_ratio, 8);
  const totalWater = toNum(raw.total_water_l, +(weight * lr).toFixed(2));
  const cap = toNum(raw.machine_capacity_kg, 350);
  const loadPct = cap > 0 ? +((weight / cap) * 100).toFixed(2) : 100;

  let fabricType = String(raw.fabric_type || '').trim().toUpperCase();
  const article = String(raw.article || '').trim();
  if (!fabricType && article) {
    const up = article.toUpperCase();
    for (const ft of ['POLYESTER', 'COTTON', 'RAYON', 'SPANDEX', 'NYLON', 'CVC', 'TC', 'T/R']) {
      if (up.includes(ft)) {
        fabricType = ft;
        break;
      }
    }
  }

  const redyeRaw = String(raw.redye ?? '0').trim().toLowerCase();
  const redyeCount = /^\d+$/.test(redyeRaw) ? Number(redyeRaw) : (['true', 'ya', 'yes'].includes(redyeRaw) ? 1 : 0);
  const redye = redyeCount >= 1 || ['true', 'ya', 'yes'].includes(redyeRaw) ? '1' : '0';

  let colorRgbVal = 0;
  if (raw.color_rgb !== undefined && raw.color_rgb !== null && raw.color_rgb !== '') {
    colorRgbVal = toNum(raw.color_rgb, 0);
  } else if (raw.color_hex) {
    const hx = String(raw.color_hex).trim().replace('#', '');
    if (hx.length === 6) {
      const r = parseInt(hx.slice(0, 2), 16) || 0;
      const g = parseInt(hx.slice(2, 4), 16) || 0;
      const b = parseInt(hx.slice(4, 6), 16) || 0;
      colorRgbVal = r | (g << 8) | (b << 16);
    }
  }

  const paramSlots = {};
  for (let i = 1; i <= 20; i += 1) {
    paramSlots[`parameter_${i}`] = i === 1 ? weight : 0;
  }
  if (raw.parameters && typeof raw.parameters === 'object') {
    for (const [pk, pv] of Object.entries(raw.parameters)) {
      if (pv === '' || pv === null || pv === undefined) continue;
      const slot = Number(String(pk).trim().toLowerCase().replace(/^parameter_?/, ''));
      if (Number.isInteger(slot) && slot >= 1 && slot <= 20) {
        paramSlots[`parameter_${slot}`] = toNum(pv, 0);
      }
    }
  }
  for (let i = 1; i <= 20; i += 1) {
    for (const alias of [`parameter_${i}`, `Parameter${i}`, `parameter${i}`]) {
      if (raw[alias] !== undefined && raw[alias] !== null && raw[alias] !== '') {
        paramSlots[`parameter_${i}`] = toNum(raw[alias], 0);
      }
    }
  }

  const ctx = {
    fabric_weight_kg: weight,
    liquor_ratio: lr,
    total_water_l: totalWater > 0 ? totalWater : +(weight * lr).toFixed(2),
    fabric_length: toNum(raw.fabric_length, 200),
    fabric_gsm: toNum(raw.fabric_gsm, 180),
    chamber_count: toNum(raw.chamber_count, 1),
    machine_capacity_kg: cap,
    load_percent: loadPct,
    machine_min_load_kg: toNum(raw.machine_min_load_kg, 150),
    machine_min_fill_l: toNum(raw.machine_min_fill_l, 500),
    machine_max_fill_l: toNum(raw.machine_max_fill_l, 6000),
    machine_max_liquor_ratio: toNum(raw.machine_max_liquor_ratio, 9),
    machine_max_temp_c: toNum(raw.machine_max_temp_c, 135),
    machine_winch_max_speed: toNum(raw.machine_winch_max_speed, 350),
    machine_max_pressure_bar: toNum(raw.machine_max_pressure_bar, 3),
    machine_seam_count: toNum(raw.machine_seam_count, 2),
    machine_dt1_max_l: toNum(raw.machine_dt1_max_l, 450),
    machine_dt2_max_l: toNum(raw.machine_dt2_max_l, 450),
    machine_st1_max_l: toNum(raw.machine_st1_max_l, 3000),
    machine_tanks_count: toNum(raw.machine_tanks_count, 3),
    fabric_type: fabricType,
    color_shade: String(raw.color_shade || '').trim().toUpperCase(),
    dye_type: String(raw.dye_type || '').trim().toUpperCase(),
    redye,
    redye_count: redyeCount,
    article,
    color_name: String(raw.color_name || '').trim(),
    color_code: String(raw.color_code || '').trim(),
    customer: String(raw.customer || '').trim(),
    batch_no: String(raw.batch_no || '').trim(),
    program_no: toNum(raw.program_no, 1),
    procedure_no: String(raw.procedure_no || raw.recipe_name || '').trim(),
    note1: String(raw.note1 || '').trim(),
    color_rgb: colorRgbVal,
    import_state: toNum(raw.import_state, 0),
    type_of_procedure_no: toNum(raw.type_of_procedure_no, 1),
    process_type_1: toNum(raw.process_type_1, 1),
    process_type_2: toNum(raw.process_type_2, 1),
    ...paramSlots,
  };
  for (const [k, v] of Object.entries(raw || {})) {
    if (/^mc_[pts]\d+$/.test(k) && v !== '' && v !== null && v !== undefined) {
      ctx[k] = toNum(v, 0);
    }
  }
  return ctx;
}

// =============================================================================
// SAFE RECURSIVE DESCENT MATH PARSER
// =============================================================================

const MATH_FUNCS = {
  round: (x, n = 0) => {
    const factor = Math.pow(10, Math.round(n));
    return Math.round(x * factor) / factor;
  },
  ceil: (x) => Math.ceil(x),
  floor: (x) => Math.floor(x),
  min: (...args) => Math.min(...args),
  max: (...args) => Math.max(...args),
  abs: (x) => Math.abs(x),
  clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)),
};

function tokenize(expr) {
  const tokens = [];
  const s = String(expr).replace(/×/g, '*').replace(/÷/g, '/');
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dots = 0;
      while (i < s.length && /[0-9.]/.test(s[i])) {
        if (s[i] === '.') dots++;
        numStr += s[i++];
      }
      if (dots > 1 || numStr === '.') throw new Error(`Angka tidak valid: '${numStr}'`);
      tokens.push({ type: 'NUM', value: parseFloat(numStr) });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let id = '';
      while (i < s.length && /[a-zA-Z0-9_]/.test(s[i])) {
        id += s[i++];
      }
      tokens.push({ type: 'ID', value: id });
      continue;
    }
    if ('+-*/%(),'.includes(ch)) {
      tokens.push({ type: 'OP', value: ch });
      i++;
      continue;
    }
    throw new Error(`Karakter tidak dikenal: '${ch}'`);
  }
  return tokens;
}

export function safeEvalMathClient(expr, context = {}) {
  if (expr === null || expr === undefined) return 0;
  if (typeof expr === 'number' && Number.isFinite(expr)) return expr;
  const trimmed = String(expr).trim();
  if (!trimmed) return 0;

  const numVars = {};
  for (const [k, v] of Object.entries(context || {})) {
    const n = Number(v);
    if (v !== '' && v !== null && Number.isFinite(n)) numVars[k] = n;
  }
  for (const k of NUMERIC_VAR_KEYS) {
    if (!(k in numVars)) numVars[k] = 0;
  }

  const tokens = tokenize(trimmed);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = (expected) => {
    const t = tokens[pos];
    if (!t || (expected && t.value !== expected)) {
      throw new Error(`Diharapkan '${expected}', ditemukan '${t ? t.value : 'akhir rumus'}'`);
    }
    pos++;
    return t;
  };

  function parseExpr() {
    let left = parseTerm();
    while (peek() && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parseUnary();
    while (peek() && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      const right = parseUnary();
      if ((op === '/' || op === '%') && right === 0) {
        throw new Error('Pembagian dengan nol (0) tidak diperbolehkan.');
      }
      if (op === '*') left = left * right;
      else if (op === '/') left = left / right;
      else left = left % right;
    }
    return left;
  }

  function parseUnary() {
    if (peek() && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = peek();
    if (!t) throw new Error('Rumus tidak lengkap.');
    if (t.type === 'NUM') {
      consume();
      return t.value;
    }
    if (t.value === '(') {
      consume('(');
      const val = parseExpr();
      consume(')');
      return val;
    }
    if (t.type === 'ID') {
      consume();
      if (peek() && peek().value === '(') {
        const fn = MATH_FUNCS[t.value];
        if (!fn) throw new Error(`Fungsi '${t.value}' tidak dikenal.`);
        consume('(');
        const args = [];
        if (peek() && peek().value !== ')') {
          args.push(parseExpr());
          while (peek() && peek().value === ',') {
            consume(',');
            args.push(parseExpr());
          }
        }
        consume(')');
        if (args.length === 0) throw new Error(`Fungsi '${t.value}()' butuh minimal 1 angka.`);
        return fn(...args);
      }
      if (t.value in numVars) return numVars[t.value];
      if (/^mc_[pts]\d+$/.test(t.value)) return 0;
      throw new Error(`Variabel '${t.value}' tidak dikenal.`);
    }
    throw new Error(`Token tidak terduga: '${t.value}'`);
  }

  const result = parseExpr();
  if (pos < tokens.length) {
    throw new Error(`Sintaks berlebih di '${tokens[pos].value}'`);
  }
  if (!Number.isFinite(result)) {
    throw new Error('Hasil perhitungan tidak valid (NaN/Infinity).');
  }
  return result;
}

export const MATH_FUNC_DOCS = [
  { key: 'round', insert: 'round(, 0)', signature: 'round(x, desimal)', description: 'Membulatkan angka x ke jumlah desimal tertentu.' },
  { key: 'min', insert: 'min(, )', signature: 'min(a, b, ...)', description: 'Mengambil nilai terkecil dari beberapa angka.' },
  { key: 'max', insert: 'max(, )', signature: 'max(a, b, ...)', description: 'Mengambil nilai terbesar dari beberapa angka.' },
  { key: 'ceil', insert: 'ceil()', signature: 'ceil(x)', description: 'Membulatkan angka x ke atas ke bilangan bulat terdekat.' },
  { key: 'floor', insert: 'floor()', signature: 'floor(x)', description: 'Membulatkan angka x ke bawah ke bilangan bulat terdekat.' },
  { key: 'abs', insert: 'abs()', signature: 'abs(x)', description: 'Mengambil nilai mutlak (selalu positif) dari x.' },
  { key: 'clamp', insert: 'clamp(, , )', signature: 'clamp(x, min, max)', description: 'Membatasi nilai x agar berada di antara min dan max.' },
];

export function validateFormulaSyntax(expr, context = {}, extraKnownVars = []) {
  const trimmed = String(expr ?? '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Rumus tidak boleh kosong.', tokens: [] };
  }

  let rawTokens = [];
  try {
    rawTokens = tokenize(trimmed);
  } catch (err) {
    return { valid: false, error: err?.message || 'Karakter rumus tidak valid.', tokens: [] };
  }

  // Classify tokens for token-pill display
  const extraSet = new Set(extraKnownVars);
  const classifiedTokens = rawTokens.map((t, idx) => {
    if (t.type === 'NUM') return { ...t, kind: 'num' };
    if (t.type === 'OP') return { ...t, kind: 'op' };
    if (t.type === 'ID') {
      const nextTok = rawTokens[idx + 1];
      if (nextTok && nextTok.value === '(') {
        return { ...t, kind: MATH_FUNCS[t.value] ? 'fn' : 'unknown' };
      }
      const isKnown =
        NUMERIC_VAR_KEYS.has(t.value) ||
        /^mc_[pts]\d+$/.test(t.value) ||
        extraSet.has(t.value) ||
        t.value in (context || {});
      return { ...t, kind: isKnown ? 'var' : 'unknown' };
    }
    return { ...t, kind: 'op' };
  });

  // Check balanced parentheses quickly for clearer error messages
  let depth = 0;
  for (const t of rawTokens) {
    if (t.value === '(') depth++;
    else if (t.value === ')') depth--;
    if (depth < 0) {
      return { valid: false, error: "Tanda kurung tutup ')' berlebih.", tokens: classifiedTokens };
    }
  }
  if (depth > 0) {
    return { valid: false, error: `Ada ${depth} tanda kurung buka '(' yang belum ditutup.`, tokens: classifiedTokens };
  }

  // Run full parser validation
  const evalCtx = { ...(context || {}) };
  extraKnownVars.forEach((k) => {
    if (!(k in evalCtx)) evalCtx[k] = 1;
  });

  try {
    safeEvalMathClient(trimmed, evalCtx);
    return { valid: true, error: null, tokens: classifiedTokens };
  } catch (err) {
    return { valid: false, error: err?.message || 'Sintaks rumus tidak valid.', tokens: classifiedTokens };
  }
}

// =============================================================================
// FORMULA EVALUATOR (ALL 4 TYPES × SINGLE/MULTI)
// =============================================================================

function applyConditionSlice(actual, cond) {
  let mode = String(cond?.slice_mode || '').trim().toLowerCase();
  const rawStart = cond?.slice_start;
  if (!mode) {
    if (rawStart === null || rawStart === undefined || String(rawStart).trim() === '') {
      return [actual, false, false];
    }
    mode = 'mid';
  }
  if (!['mid', 'left', 'right', 'len'].includes(mode)) {
    return [actual, false, false];
  }

  const trimMode = String(cond?.slice_trim || 'rtrim').trim().toLowerCase();
  let s = actual === null || actual === undefined ? '' : String(actual);
  if (trimMode === 'rtrim') s = s.trimEnd();
  else if (trimMode === 'ltrim') s = s.trimStart();
  else if (trimMode === 'trim') s = s.trim();

  if (mode === 'len') {
    return [s.length, true, true];
  }

  const rawLen = cond?.slice_len;
  let length = (rawLen !== null && rawLen !== undefined && String(rawLen).trim() !== '')
    ? parseInt(rawLen, 10)
    : 1;
  if (!Number.isFinite(length) || length < 1) length = 1;

  if (mode === 'left') {
    return [s.slice(0, length), true, false];
  }
  if (mode === 'right') {
    return [length <= s.length ? s.slice(s.length - length) : s, true, false];
  }

  const start = (rawStart !== null && rawStart !== undefined && String(rawStart).trim() !== '')
    ? parseInt(rawStart, 10)
    : 1;
  if (!Number.isFinite(start) || start < 1) {
    return [actual, false, false];
  }
  const idx = start - 1;
  return [s.slice(idx, idx + length), true, false];
}

function evalConditionClient(cond, ctx) {
  const varKey = String(cond.var || '').trim();
  const op = String(cond.op || '==').trim().toLowerCase();
  const [actual, wasSliced, forceNum] = applyConditionSlice(ctx[varKey], cond);
  const isNum = forceNum || (NUMERIC_VAR_KEYS.has(varKey) && !wasSliced) || ['>', '>=', '<', '<=', 'between'].includes(op);

  if (isNum) {
    const resolveTarget = (rawT, defVal = 0) => {
      if (rawT === null || rawT === undefined || rawT === '') return defVal;
      const n = Number(rawT);
      if (Number.isFinite(n)) return n;
      try {
        return safeEvalMathClient(String(rawT), ctx);
      } catch {
        return defVal;
      }
    };
    const a = toNum(actual, 0);
    const t = resolveTarget(cond.value, 0);
    if (op === '>') return a > t;
    if (op === '>=') return a >= t;
    if (op === '<') return a < t;
    if (op === '<=') return a <= t;
    if (op === '==' || op === '=' || op === 'equals') return Math.abs(a - t) < 1e-9;
    if (op === '!=' || op === '<>' || op === 'not_equals') return Math.abs(a - t) >= 1e-9;
    if (op === 'between') {
      const t2 = resolveTarget(cond.value2, t);
      const lo = Math.min(t, t2);
      const hi = Math.max(t, t2);
      return a >= lo && a <= hi;
    }
    return false;
  }

  const aStr = String(actual || '').trim().toUpperCase();
  const tStr = String(cond.value || '').trim().toUpperCase();
  if (op === '==' || op === '=' || op === 'equals') return aStr === tStr;
  if (op === '!=' || op === '<>' || op === 'not_equals') return aStr !== tStr;
  if (op === 'contains') {
    if (!tStr) return false;
    return tStr.split(',').map((x) => x.trim()).filter(Boolean).some((tok) => aStr.includes(tok));
  }
  if (op === 'contains_not_first') {
    if (!tStr) return false;
    return tStr.split(',').map((x) => x.trim()).filter(Boolean).some((tok) => aStr.indexOf(tok) > 0);
  }
  if (op === 'not_contains') {
    if (!tStr) return true;
    return tStr.split(',').map((x) => x.trim()).filter(Boolean).every((tok) => !aStr.includes(tok));
  }
  if (op === 'starts_with') return tStr ? aStr.startsWith(tStr) : false;
  if (op === 'in') {
    return tStr.split(',').map((x) => x.trim()).filter(Boolean).includes(aStr);
  }
  return false;
}

function postprocess(rawVal, dp, minVal, maxVal) {
  let val = Number(rawVal);
  let clamped = false;
  if (minVal !== null && minVal !== undefined && minVal !== '' && val < Number(minVal)) {
    val = Number(minVal);
    clamped = true;
  }
  if (maxVal !== null && maxVal !== undefined && maxVal !== '' && val > Number(maxVal)) {
    val = Number(maxVal);
    clamped = true;
  }
  const places = dp === null || dp === undefined ? 1 : Math.max(0, Math.min(4, Number(dp)));
  const factor = Math.pow(10, places);
  val = Math.round(val * factor) / factor;
  return { val, clamped };
}

export function evaluateFormulaClient(formula, rawBatchContext = {}) {
  try {
    const ctx = buildBatchContextClient(rawBatchContext);
    const fType = String(formula.formula_type || 'MATH').toUpperCase();
    const outMode = String(formula.output_mode || 'SINGLE').toUpperCase();
    const def = formula.definition || {};
    const outputsSpec = (Array.isArray(formula.outputs) && formula.outputs.length > 0)
      ? formula.outputs
      : [{
          key: 'value',
          label: formula.name || 'Hasil',
          unit: formula.unit || '',
          decimal_places: formula.decimal_places ?? 1,
          min_value: formula.min_value ?? null,
          max_value: formula.max_value ?? null,
          default_fallback: formula.default_fallback ?? 0,
        }];

    let matchedIdx = null;
    let matchedLabel = '';
    let exprMap = {};

    if (fType === 'MATH') {
      matchedIdx = 0;
      matchedLabel = 'Rumus Matematika';
      exprMap = outMode === 'MULTI'
        ? { ...(def.expressions || {}) }
        : { [outputsSpec[0].key]: def.expression ?? '0' };
    } else if (fType === 'IF_ELSE') {
      const rules = def.rules || [];
      let found = false;
      for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        const conds = rule.conditions || [];
        if (conds.length === 0) continue;
        const logic = String(rule.logic || 'AND').toUpperCase();
        const checks = conds.map((c) => evalConditionClient(c, ctx));
        const ok = logic === 'AND' ? checks.every(Boolean) : checks.some(Boolean);
        if (ok) {
          matchedIdx = i;
          matchedLabel = rule.label || `Kondisi #${i + 1}`;
          exprMap = outMode === 'MULTI'
            ? { ...(rule.outputs || {}) }
            : { [outputsSpec[0].key]: rule.result_expr ?? '0' };
          found = true;
          break;
        }
      }
      if (!found) {
        matchedIdx = -1;
        matchedLabel = 'Selain Itu (ELSE / Default)';
        exprMap = outMode === 'MULTI'
          ? { ...(def.else_outputs || {}) }
          : { [outputsSpec[0].key]: def.else_expr ?? '0' };
      }
    } else if (fType === 'RANGE_TABLE') {
      const inputVar = def.input_var || 'fabric_weight_kg';
      const actual = toNum(ctx[inputVar], 0);
      const rows = def.rows || [];
      let found = false;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const minOk = (r.min === null || r.min === undefined || r.min === '') ? true : actual >= toNum(r.min);
        const maxOk = (r.max === null || r.max === undefined || r.max === '') ? true : actual <= toNum(r.max);
        if (minOk && maxOk) {
          matchedIdx = i;
          matchedLabel = r.label || `Rentang #${i + 1}`;
          exprMap = outMode === 'MULTI'
            ? { ...(r.outputs || {}) }
            : { [outputsSpec[0].key]: r.result_expr ?? '0' };
          found = true;
          break;
        }
      }
      if (!found) {
        matchedIdx = -1;
        matchedLabel = 'Di luar rentang (Default)';
        exprMap = outMode === 'MULTI'
          ? { ...(def.default_outputs || {}) }
          : { [outputsSpec[0].key]: def.default_expr ?? '0' };
      }
    } else if (fType === 'LOOKUP_TABLE') {
      const inputVar = def.input_var || 'fabric_type';
      const defMode = String(def.match_mode || 'contains').toLowerCase();
      const actualStr = String(ctx[inputVar] || '').trim().toUpperCase();
      const rows = def.rows || [];
      let found = false;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const rawVals = String(r.match_values || '').trim().toUpperCase();
        if (!rawVals) continue;
        const tokens = rawVals.split(',').map((x) => x.trim()).filter(Boolean);
        const mode = String(r.match_mode || defMode).toLowerCase();
        const isMatch = mode === 'equals'
          ? tokens.includes(actualStr)
          : tokens.some((tok) => actualStr.includes(tok));
        if (isMatch) {
          matchedIdx = i;
          matchedLabel = r.label || `Cocok '${r.match_values}'`;
          exprMap = outMode === 'MULTI'
            ? { ...(r.outputs || {}) }
            : { [outputsSpec[0].key]: r.result_expr ?? '0' };
          found = true;
          break;
        }
      }
      if (!found) {
        matchedIdx = -1;
        matchedLabel = 'Lainnya (Default)';
        exprMap = outMode === 'MULTI'
          ? { ...(def.default_outputs || {}) }
          : { [outputsSpec[0].key]: def.default_expr ?? '0' };
      }
    }

    const values = {};
    let anyClamped = false;
    for (const spec of outputsSpec) {
      const expr = exprMap[spec.key];
      const rawV = (expr === null || expr === undefined || String(expr).trim() === '')
        ? toNum(spec.default_fallback, toNum(formula.default_fallback, 0))
        : safeEvalMathClient(expr, ctx);
      const { val, clamped } = postprocess(
        rawV,
        spec.decimal_places ?? formula.decimal_places ?? 1,
        spec.min_value ?? (outMode === 'SINGLE' ? formula.min_value : null),
        spec.max_value ?? (outMode === 'SINGLE' ? formula.max_value : null)
      );
      if (clamped) anyClamped = true;
      values[spec.key] = {
        key: spec.key,
        label: spec.label || spec.key,
        unit: spec.unit || (outMode === 'SINGLE' ? (formula.unit || '') : ''),
        raw_value: +rawV.toFixed(4),
        value: val,
        clamped,
        expression: String(expr ?? ''),
      };
    }

    return {
      ok: true,
      output_mode: outMode,
      value: values[outputsSpec[0].key].value,
      values,
      matched_rule_index: matchedIdx,
      matched_label: matchedLabel,
      clamped: anyClamped,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      value: 0,
      values: {},
      matched_rule_index: null,
      matched_label: '',
      clamped: false,
      error: err.message || 'Gagal menghitung formula',
    };
  }
}

export function getVarLabel(key) {
  const found = DEFAULT_BATCH_VARIABLES.find((v) => v.key === key);
  return found ? found.label : key;
}

export function summarizeFormulaIndonesian(formula) {
  if (!formula) return '';
  const fType = String(formula.formula_type || 'MATH').toUpperCase();
  const outMode = String(formula.output_mode || 'SINGLE').toUpperCase();
  const def = formula.definition || {};
  const unit = formula.unit ? ` ${formula.unit}` : '';

  const fmtOutputs = (obj) => {
    if (!obj) return '0';
    return Object.entries(obj).map(([k, v]) => `${k}=${v}`).join(', ');
  };

  if (fType === 'MATH') {
    if (outMode === 'MULTI') {
      return `Hitung otomatis: ${fmtOutputs(def.expressions)}`;
    }
    return `Hasil = ${def.expression || '0'}${unit}`;
  }
  if (fType === 'IF_ELSE') {
    const rules = def.rules || [];
    const parts = rules.slice(0, 3).map((r, i) => {
      const condText = (r.conditions || [])
        .map((c) => {
          const mode = c.slice_mode || (c.slice_start ? 'mid' : '');
          const sliceTag = mode === 'len'
            ? ' [Len]'
            : mode === 'left'
              ? ` [Left:${c.slice_len || 1}]`
              : mode === 'right'
                ? ` [Right:${c.slice_len || 1}]`
                : mode === 'mid'
                  ? ` [${c.slice_start || 1}:${c.slice_len || 1}]`
                  : '';
          return `${getVarLabel(c.var)}${sliceTag} ${c.op} ${c.value}${c.op === 'between' ? `..${c.value2}` : ''}`;
        })
        .join(` ${r.logic === 'OR' ? 'ATAU' : 'DAN'} `);
      const resText = outMode === 'MULTI' ? fmtOutputs(r.outputs) : `${r.result_expr}${unit}`;
      return `${i === 0 ? 'JIKA' : 'ELSE IF'} (${condText || '...'}) → ${resText}`;
    });
    const elseText = outMode === 'MULTI' ? fmtOutputs(def.else_outputs) : `${def.else_expr ?? '0'}${unit}`;
    parts.push(`SELAIN ITU → ${elseText}`);
    return parts.join(' ; ');
  }
  if (fType === 'RANGE_TABLE') {
    const vLabel = getVarLabel(def.input_var || 'fabric_weight_kg');
    const count = (def.rows || []).length;
    return `Tabel Rentang ${vLabel} (${count} kelas rentang)`;
  }
  if (fType === 'LOOKUP_TABLE') {
    const vLabel = getVarLabel(def.input_var || 'fabric_type');
    const count = (def.rows || []).length;
    return `Tabel Pemetaan ${vLabel} (${count} kategori)`;
  }
  return '';
}
