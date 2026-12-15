"""
OpenOrgaTEX Safe Parameter Formula Engine
Evaluates dynamic step-parameter formulas from batch inputs without using Python eval().

Supports 4 formula types:
  - MATH: Direct mathematical expression using batch numeric variables
  - IF_ELSE: Ordered IF / ELSE IF / ELSE rules with AND/OR multi-conditions
  - RANGE_TABLE: Excel-like numeric range brackets (min..max -> value/expression)
  - LOOKUP_TABLE: Category/text keyword mapping (fabric type, shade, article, etc.)

Supports 2 output modes:
  - SINGLE: Evaluates to a single numeric parameter value
  - MULTI: Evaluates multiple named parameter outputs at once (e.g., Temp + Gradient + Hold)
"""

import ast
import copy
import json
import math
from typing import Any, Dict, List, Optional, Tuple


class FormulaEvaluationError(ValueError):
    """Raised when a formula expression or structure is invalid or unsafe."""


# =============================================================================
# 1. CATALOG OF BATCH INPUT VARIABLES (Single Source of Truth for Backend & UI)
# =============================================================================

FABRIC_TYPE_OPTIONS = [
    "COTTON", "POLYESTER", "TC", "CVC", "RAYON", "SPANDEX", "NYLON", "T/R", "LINEN", "WOOL"
]

COLOR_SHADE_OPTIONS = [
    "PUTIH", "MUDA", "SEDANG", "TUA", "HITAM"
]

DYE_TYPE_OPTIONS = [
    "REACTIVE", "DISPERSE", "DOUBLE", "DIRECT", "ACID", "VAT"
]

REDYE_OPTIONS = [
    {"value": "0", "label": "Normal (0)"},
    {"value": "1", "label": "Redye / Celup Ulang (1)"}
]

BATCH_VARIABLES_CATALOG: List[Dict[str, Any]] = [
    # Numeric / Physical
    {
        "key": "fabric_weight_kg",
        "label": "Berat Kain",
        "type": "number",
        "unit": "kg",
        "group": "Fisik & Kapasitas",
        "sample": 350.0,
        "description": "Berat kain yang dicelup dalam kilogram"
    },
    {
        "key": "liquor_ratio",
        "label": "Liquor Ratio",
        "type": "number",
        "unit": "1:x",
        "group": "Fisik & Kapasitas",
        "sample": 8.0,
        "description": "Perbandingan air terhadap berat kain"
    },
    {
        "key": "total_water_l",
        "label": "Total Air (Otomatis)",
        "type": "number",
        "unit": "L",
        "group": "Fisik & Kapasitas",
        "sample": 2800.0,
        "description": "Otomatis dihitung: Berat Kain × Liquor Ratio"
    },
    {
        "key": "fabric_length",
        "label": "Panjang Kain",
        "type": "number",
        "unit": "m",
        "group": "Fisik & Kapasitas",
        "sample": 200.0,
        "description": "Panjang total kain dalam meter"
    },
    {
        "key": "fabric_gsm",
        "label": "Gramasi Kain (GSM)",
        "type": "number",
        "unit": "g/m²",
        "group": "Fisik & Kapasitas",
        "sample": 180.0,
        "description": "Ketebalan/gramasi kain dalam gram per meter persegi"
    },
    {
        "key": "chamber_count",
        "label": "Jumlah Rope / Chamber",
        "type": "number",
        "unit": "pcs",
        "group": "Fisik & Kapasitas",
        "sample": 2,
        "description": "Jumlah rope atau chamber mesin yang terisi"
    },
    {
        "key": "machine_capacity_kg",
        "label": "Kapasitas Mesin",
        "type": "number",
        "unit": "kg",
        "group": "Fisik & Kapasitas",
        "sample": 350.0,
        "description": "Kapasitas maksimal mesin (otomatis dari Master Mesin)"
    },
    {
        "key": "load_percent",
        "label": "Persen Beban Mesin",
        "type": "number",
        "unit": "%",
        "group": "Fisik & Kapasitas",
        "sample": 100.0,
        "description": "Otomatis dihitung: (Berat Kain ÷ Kapasitas Mesin) × 100"
    },
    # Config Mesin (otomatis dari MACHCONF.CNF / machine_profile.json)
    {
        "key": "machine_min_load_kg",
        "label": "Beban Min Mesin",
        "type": "number",
        "unit": "kg",
        "group": "Config Mesin (MACHCONF)",
        "sample": 150.0,
        "description": "Beban kain minimum mesin dari MACHCONF.CNF"
    },
    {
        "key": "machine_min_fill_l",
        "label": "Air Min Mesin",
        "type": "number",
        "unit": "L",
        "group": "Config Mesin (MACHCONF)",
        "sample": 500.0,
        "description": "Volume pengisian air minimum Main Tank dari MACHCONF.CNF"
    },
    {
        "key": "machine_max_fill_l",
        "label": "Air Maks Mesin",
        "type": "number",
        "unit": "L",
        "group": "Config Mesin (MACHCONF)",
        "sample": 6000.0,
        "description": "Volume pengisian air maksimum Main Tank dari MACHCONF.CNF"
    },
    {
        "key": "machine_max_liquor_ratio",
        "label": "LR Maks Mesin",
        "type": "number",
        "unit": "1:x",
        "group": "Config Mesin (MACHCONF)",
        "sample": 9.0,
        "description": "Batas maksimum Liquor Ratio mesin dari MACHCONF.CNF"
    },
    {
        "key": "machine_max_temp_c",
        "label": "Suhu Maks Mesin",
        "type": "number",
        "unit": "°C",
        "group": "Config Mesin (MACHCONF)",
        "sample": 135.0,
        "description": "Batas suhu maksimum mesin dari MACHCONF.CNF"
    },
    {
        "key": "machine_winch_max_speed",
        "label": "Winch Maks Mesin",
        "type": "number",
        "unit": "m/min",
        "group": "Config Mesin (MACHCONF)",
        "sample": 350.0,
        "description": "Kecepatan winch maksimum mesin dari MACHCONF.CNF"
    },
    {
        "key": "machine_max_pressure_bar",
        "label": "Tekanan Maks Mesin",
        "type": "number",
        "unit": "bar",
        "group": "Config Mesin (MACHCONF)",
        "sample": 3.0,
        "description": "Batas tekanan diferensial maksimum mesin dari MACHCONF.CNF"
    },
    {
        "key": "machine_seam_count",
        "label": "Jumlah Tube / Seam",
        "type": "number",
        "unit": "pcs",
        "group": "Config Mesin (MACHCONF)",
        "sample": 2,
        "description": "Jumlah seam / tube kain mesin dari MACHCONF.CNF"
    },
    {
        "key": "machine_dt1_max_l",
        "label": "Kapasitas DT1",
        "type": "number",
        "unit": "L",
        "group": "Config Mesin (MACHCONF)",
        "sample": 450.0,
        "description": "Kapasitas maksimum Addition Tank 1 (DT1) dari MACHCONF.CNF"
    },
    {
        "key": "machine_dt2_max_l",
        "label": "Kapasitas DT2",
        "type": "number",
        "unit": "L",
        "group": "Config Mesin (MACHCONF)",
        "sample": 450.0,
        "description": "Kapasitas maksimum Addition Tank 2 (DT2) dari MACHCONF.CNF"
    },
    {
        "key": "machine_st1_max_l",
        "label": "Kapasitas Stock Tank",
        "type": "number",
        "unit": "L",
        "group": "Config Mesin (MACHCONF)",
        "sample": 3000.0,
        "description": "Kapasitas maksimum Stock Tank (ST1) dari MACHCONF.CNF"
    },
    {
        "key": "machine_tanks_count",
        "label": "Jumlah Tangki Mesin",
        "type": "number",
        "unit": "pcs",
        "group": "Config Mesin (MACHCONF)",
        "sample": 3,
        "description": "Total tangki tambahan (DT + ST) mesin dari MACHCONF.CNF"
    },
    # Categorical / Text
    {
        "key": "fabric_type",
        "label": "Jenis Kain / Serat",
        "type": "select",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "COTTON",
        "options": FABRIC_TYPE_OPTIONS,
        "description": "Jenis serat kain utama (Cotton, Polyester, TC, CVC, Rayon, dll.)"
    },
    {
        "key": "color_shade",
        "label": "Kedalaman Warna (Shade)",
        "type": "select",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "TUA",
        "options": COLOR_SHADE_OPTIONS,
        "description": "Tingkat kepekatan warna (Putih, Muda, Sedang, Tua, Hitam)"
    },
    {
        "key": "dye_type",
        "label": "Jenis Zat Warna",
        "type": "select",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "REACTIVE",
        "options": DYE_TYPE_OPTIONS,
        "description": "Golongan zat warna yang digunakan (Reactive, Disperse, Double, dll.)"
    },
    {
        "key": "redye",
        "label": "Status Redye (Celup Ulang)",
        "type": "select",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "0",
        "options": ["0", "1"],
        "option_labels": {"0": "Normal (0)", "1": "Redye / Celup Ulang (1)"},
        "description": "0 = Proses normal, 1 = Celup ulang / perbaikan warna"
    },
    {
        "key": "article",
        "label": "Artikel Kain",
        "type": "text",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "CM 30S RIB 100% Cotton",
        "description": "Kode atau deskripsi artikel kain"
    },
    {
        "key": "color_name",
        "label": "Nama Warna",
        "type": "text",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "UNGU TUA",
        "description": "Nama warna pada order produksi"
    },
    {
        "key": "color_code",
        "label": "Kode Warna",
        "type": "text",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "1650159",
        "description": "Kode referensi warna"
    },
    {
        "key": "customer",
        "label": "Customer",
        "type": "text",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "PT. SMM JETFLOW",
        "description": "Nama pelanggan / buyer"
    },
    {
        "key": "quality_no",
        "label": "Quality No (_QualityNo)",
        "type": "text",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": "30S RIB TWIST",
        "description": "Kode kualitas kain OrgaTEX (default dari Artikel). Contoh: 16S, 18S, TWICE, TWIST"
    },
    {
        "key": "color_digit4",
        "label": "Digit ke-4 Kode Warna",
        "type": "number",
        "unit": "",
        "group": "Kain, Warna & Proses",
        "sample": 5,
        "description": "Karakter ke-4 dari Kode Warna (setara Mid(RTrim(_ColorNo),4,1)); 0 jika kosong/bukan angka"
    },
    {
        "key": "group_no",
        "label": "Group No (_GroupNo)",
        "type": "number",
        "unit": "",
        "group": "Fisik & Kapasitas",
        "sample": 1,
        "description": "Nomor grup step/program OrgaTEX (1-15)"
    },
    # OrgaTEX Batch Metadata & Parameter Resep (Parameter11, 15..18, 20)
    {
        "key": "batch_no",
        "label": "Nomor Dyelot / Batch",
        "type": "text",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": "DL-2026-001",
        "description": "Nomor lot/dyelot produksi"
    },
    {
        "key": "procedure_no",
        "label": "Procedure No",
        "type": "text",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": "REACTIVE COTTON 60C",
        "description": "Nama atau kode program celup OrgaTEX"
    },
    {
        "key": "note1",
        "label": "Note1 (List No Data)",
        "type": "text",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": "LOT-001A,LOT-001B",
        "description": "Catatan / list nomor data dalam 1 batch"
    },
    {
        "key": "color_rgb",
        "label": "Warna COLORREF (4-Byte RGB)",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 8388736,
        "description": "Nilai integer Windows COLORREF 4-byte RGB (0x00BBGGRR)"
    },
    {
        "key": "redye_count",
        "label": "Redye (Celupan Ke-)",
        "type": "number",
        "unit": "x",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 0,
        "description": "Urutan celupan numerik mulai dari 0"
    },
    {
        "key": "import_state",
        "label": "ImportState",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 4,
        "description": "Status import OrgaTEX (4 = Auto Release)"
    },
    {
        "key": "type_of_procedure_no",
        "label": "TypeOfProcedureNo",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 1,
        "description": "Tipe eksekusi program celup OrgaTEX (default 1)"
    },
    {
        "key": "process_type_1",
        "label": "ProcessType1 (Tipe Proses)",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 1,
        "description": "Tipe proses OrgaTEX (default 1 = Dyeing)"
    },
    {
        "key": "process_type_2",
        "label": "ProcessType2 (Tipe Order)",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 1,
        "description": "Tipe order OrgaTEX (default 1)"
    },
    {
        "key": "parameter_11",
        "label": "Parameter11 (Cycle Time)",
        "type": "number",
        "unit": "min",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 2.0,
        "description": "Parameter11 OrgaTEX (Cycle Time)"
    },
    {
        "key": "parameter_15",
        "label": "Parameter15 (Soda Addition)",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 0.0,
        "description": "Parameter15 OrgaTEX (Hasil perhitungan resep Soda)"
    },
    {
        "key": "parameter_16",
        "label": "Parameter16 (Salt Addition)",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 0.0,
        "description": "Parameter16 OrgaTEX (Hasil perhitungan resep Salt)"
    },
    {
        "key": "parameter_17",
        "label": "Parameter17 (Dye Addition)",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 0.0,
        "description": "Parameter17 OrgaTEX (Hasil perhitungan resep Dye)"
    },
    {
        "key": "parameter_18",
        "label": "Parameter18 (Water Addition)",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 0.0,
        "description": "Parameter18 OrgaTEX (Hasil perhitungan resep Water)"
    },
    {
        "key": "parameter_20",
        "label": "Parameter20 (Fabric Width)",
        "type": "number",
        "unit": "",
        "group": "Parameter Resep & OrgaTEX",
        "sample": 6.0,
        "description": "Parameter20 OrgaTEX (Fabric Width)"
    },
]

NUMERIC_VARIABLE_KEYS = {v["key"] for v in BATCH_VARIABLES_CATALOG if v["type"] == "number"}
ALL_VARIABLE_KEYS = {v["key"] for v in BATCH_VARIABLES_CATALOG}


# =============================================================================
# 2. READY-TO-USE TEXTILE DYEING FORMULA TEMPLATES
# =============================================================================

FORMULA_TEMPLATES: List[Dict[str, Any]] = [
    {
        "code": "FX-AIR-AUTO",
        "name": "Volume Air Otomatis (Berat × LR)",
        "description": "Menghitung volume air pengisian otomatis berdasarkan Berat Kain × Liquor Ratio dengan batas minimum 500 L.",
        "formula_type": "MATH",
        "output_mode": "SINGLE",
        "target_function_id": 713,
        "target_function_name": "Fill Level",
        "unit": "L",
        "decimal_places": 0,
        "min_value": 300,
        "max_value": 10000,
        "default_fallback": 2500,
        "outputs": [
            {"key": "value", "label": "Volume Air", "unit": "L", "decimal_places": 0, "min_value": 300, "max_value": 10000, "default_fallback": 2500, "default_param_slot": 2}
        ],
        "definition": {
            "expression": "max(fabric_weight_kg * liquor_ratio, 500)"
        }
    },
    {
        "code": "FX-SUHU-KAIN",
        "name": "Target Suhu Berdasarkan Jenis Kain",
        "description": "Memetakan Jenis Kain langsung ke suhu celup standar (Polyester 130°C, TC/CVC 115°C, Cotton 60°C, Rayon 50°C).",
        "formula_type": "LOOKUP_TABLE",
        "output_mode": "SINGLE",
        "target_function_id": 141,
        "target_function_name": "Temperature Control",
        "unit": "°C",
        "decimal_places": 1,
        "min_value": 20,
        "max_value": 140,
        "default_fallback": 60,
        "outputs": [
            {"key": "value", "label": "Target Suhu", "unit": "°C", "decimal_places": 1, "min_value": 20, "max_value": 140, "default_fallback": 60, "default_param_slot": 1}
        ],
        "definition": {
            "input_var": "fabric_type",
            "match_mode": "contains",
            "rows": [
                {"match_values": "POLYESTER, PES", "match_mode": "contains", "result_expr": "130", "label": "Polyester HT"},
                {"match_values": "TC, CVC, T/R", "match_mode": "contains", "result_expr": "115", "label": "Campuran TC / CVC"},
                {"match_values": "COTTON, CM", "match_mode": "contains", "result_expr": "60", "label": "Cotton Reaktif"},
                {"match_values": "RAYON, VISCOSE", "match_mode": "contains", "result_expr": "50", "label": "Rayon / Viscose"}
            ],
            "default_expr": "60"
        }
    },
    {
        "code": "FX-HOLD-BERAT",
        "name": "Waktu Hold Berdasarkan Berat Kain",
        "description": "Tabel rentang berat kain (kg) untuk menentukan durasi tahan suhu secara otomatis.",
        "formula_type": "RANGE_TABLE",
        "output_mode": "SINGLE",
        "target_function_id": 141,
        "target_function_name": "Temperature Control",
        "unit": "min",
        "decimal_places": 0,
        "min_value": 5,
        "max_value": 180,
        "default_fallback": 35,
        "outputs": [
            {"key": "value", "label": "Waktu Hold", "unit": "min", "decimal_places": 0, "min_value": 5, "max_value": 180, "default_fallback": 35, "default_param_slot": 3}
        ],
        "definition": {
            "input_var": "fabric_weight_kg",
            "rows": [
                {"min": 0, "max": 100, "result_expr": "25", "label": "Lot Kecil (≤100 kg)"},
                {"min": 100.01, "max": 250, "result_expr": "35", "label": "Lot Sedang (100–250 kg)"},
                {"min": 250.01, "max": 400, "result_expr": "45", "label": "Lot Besar (250–400 kg)"},
                {"min": 400.01, "max": None, "result_expr": "60", "label": "Lot Extra (>400 kg)"}
            ],
            "default_expr": "35"
        }
    },
    {
        "code": "FX-POMPA-ADAPTIF",
        "name": "Kecepatan Pompa Adaptif (IF–ELSE)",
        "description": "Menyesuaikan kecepatan pompa berdasarkan Persen Beban Mesin, Jenis Kain, dan Status Redye.",
        "formula_type": "IF_ELSE",
        "output_mode": "SINGLE",
        "target_function_id": 404,
        "target_function_name": "Dye Liquor Pump",
        "unit": "%",
        "decimal_places": 0,
        "min_value": 30,
        "max_value": 100,
        "default_fallback": 75,
        "outputs": [
            {"key": "value", "label": "Kecepatan Pompa", "unit": "%", "decimal_places": 0, "min_value": 30, "max_value": 100, "default_fallback": 75, "default_param_slot": 2}
        ],
        "definition": {
            "rules": [
                {
                    "label": "Beban tinggi (>85%) untuk kain tebal",
                    "logic": "AND",
                    "conditions": [
                        {"var": "load_percent", "op": ">", "value": 85},
                        {"var": "fabric_gsm", "op": ">=", "value": 200}
                    ],
                    "result_expr": "90"
                },
                {
                    "label": "Kain halus (Rayon / Spandex)",
                    "logic": "OR",
                    "conditions": [
                        {"var": "fabric_type", "op": "contains", "value": "RAYON"},
                        {"var": "fabric_type", "op": "contains", "value": "SPANDEX"}
                    ],
                    "result_expr": "65"
                },
                {
                    "label": "Beban rendah (<50%)",
                    "logic": "AND",
                    "conditions": [
                        {"var": "load_percent", "op": "<", "value": 50}
                    ],
                    "result_expr": "70"
                }
            ],
            "else_expr": "80"
        }
    },
    {
        "code": "FX-PAKET-TEMP",
        "name": "Paket Lengkap Temperature Control (Suhu + Gradient + Hold)",
        "description": "1 Formula mengisi 3 parameter F141 sekaligus (P1 Suhu, P2 Gradient, P3 Hold Time) berdasarkan Jenis Kain.",
        "formula_type": "LOOKUP_TABLE",
        "output_mode": "MULTI",
        "target_function_id": 141,
        "target_function_name": "Temperature Control",
        "unit": "",
        "decimal_places": 1,
        "default_fallback": 60,
        "outputs": [
            {"key": "suhu", "label": "Target Suhu", "unit": "°C", "decimal_places": 1, "min_value": 20, "max_value": 140, "default_fallback": 60, "default_param_slot": 1},
            {"key": "gradient", "label": "Gradient", "unit": "°C/min", "decimal_places": 1, "min_value": 0.5, "max_value": 5.0, "default_fallback": 1.5, "default_param_slot": 2},
            {"key": "hold", "label": "Hold Time", "unit": "min", "decimal_places": 0, "min_value": 5, "max_value": 180, "default_fallback": 45, "default_param_slot": 3}
        ],
        "definition": {
            "input_var": "fabric_type",
            "match_mode": "contains",
            "rows": [
                {
                    "match_values": "POLYESTER, PES",
                    "match_mode": "contains",
                    "label": "Polyester HT 130°C",
                    "outputs": {"suhu": "130", "gradient": "2.0", "hold": "45"}
                },
                {
                    "match_values": "COTTON, CM",
                    "match_mode": "contains",
                    "label": "Cotton Reaktif 60°C",
                    "outputs": {"suhu": "60", "gradient": "1.5", "hold": "round(fabric_weight_kg * 0.08 + 25, 0)"}
                },
                {
                    "match_values": "RAYON, VISCOSE",
                    "match_mode": "contains",
                    "label": "Rayon Soft 50°C",
                    "outputs": {"suhu": "50", "gradient": "1.0", "hold": "30"}
                }
            ],
            "default_outputs": {"suhu": "60", "gradient": "1.5", "hold": "40"}
        }
    }
]


# =============================================================================
# 3. SAFE AST MATHEMATICAL EXPRESSION EVALUATOR (NO Python eval!)
# =============================================================================

def _fn_clamp(val: float, lo: float, hi: float) -> float:
    return max(float(lo), min(float(hi), float(val)))


SAFE_MATH_FUNCTIONS = {
    "round": lambda x, n=0: round(float(x), int(n)),
    "ceil": lambda x: float(math.ceil(float(x))),
    "floor": lambda x: float(math.floor(float(x))),
    "min": lambda *args: float(min(args)),
    "max": lambda *args: float(max(args)),
    "abs": lambda x: float(abs(float(x))),
    "clamp": _fn_clamp,
}

SAFE_BIN_OPS = {
    ast.Add: lambda a, b: a + b,
    ast.Sub: lambda a, b: a - b,
    ast.Mult: lambda a, b: a * b,
    ast.Div: lambda a, b: _safe_div(a, b),
    ast.Mod: lambda a, b: _safe_mod(a, b),
}

SAFE_UNARY_OPS = {
    ast.UAdd: lambda a: +a,
    ast.USub: lambda a: -a,
}


def _safe_div(a: float, b: float) -> float:
    if b == 0:
        raise FormulaEvaluationError("Pembagian dengan nol (0) tidak diperbolehkan.")
    return a / b


def _safe_mod(a: float, b: float) -> float:
    if b == 0:
        raise FormulaEvaluationError("Modulo dengan nol (0) tidak diperbolehkan.")
    return a % b


def _eval_ast_node(node: ast.AST, numeric_vars: Dict[str, float], depth: int = 0) -> float:
    if depth > 40:
        raise FormulaEvaluationError("Rumus terlalu dalam/kompleks.")

    if isinstance(node, ast.Expression):
        return _eval_ast_node(node.body, numeric_vars, depth + 1)

    if isinstance(node, ast.Constant):
        if isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return float(node.value)
        raise FormulaEvaluationError(f"Konstanta tidak valid dalam rumus matematika: {node.value!r}")

    if isinstance(node, ast.Name):
        if node.id in numeric_vars:
            return float(numeric_vars[node.id])
        # Allow dynamic MACHCONF keys (mc_p<id>, mc_t<id>, mc_s<id>, mc_c<k>_<i>, mc_lvl<k>_max)
        if (
            (len(node.id) >= 5 and node.id[:4] in ("mc_p", "mc_t", "mc_s") and node.id[4:].isdigit())
            or node.id.startswith(("mc_c", "mc_lvl"))
        ):
            return 0.0
        raise FormulaEvaluationError(f"Variabel tidak dikenal dalam rumus: '{node.id}'")

    if isinstance(node, ast.BinOp):
        op_fn = SAFE_BIN_OPS.get(type(node.op))
        if not op_fn:
            raise FormulaEvaluationError(f"Operator tidak didukung: {type(node.op).__name__}")
        left = _eval_ast_node(node.left, numeric_vars, depth + 1)
        right = _eval_ast_node(node.right, numeric_vars, depth + 1)
        return float(op_fn(left, right))

    if isinstance(node, ast.UnaryOp):
        op_fn = SAFE_UNARY_OPS.get(type(node.op))
        if not op_fn:
            raise FormulaEvaluationError(f"Operator unary tidak didukung: {type(node.op).__name__}")
        return float(op_fn(_eval_ast_node(node.operand, numeric_vars, depth + 1)))

    if isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name):
            raise FormulaEvaluationError("Pemanggilan fungsi tidak valid.")
        fn_name = node.func.id
        if fn_name not in SAFE_MATH_FUNCTIONS:
            raise FormulaEvaluationError(
                f"Fungsi '{fn_name}' tidak diizinkan. Gunakan: {', '.join(sorted(SAFE_MATH_FUNCTIONS.keys()))}."
            )
        if node.keywords:
            raise FormulaEvaluationError("Argumen keyword tidak didukung pada fungsi matematika.")
        args = [_eval_ast_node(arg, numeric_vars, depth + 1) for arg in node.args]
        if not args:
            raise FormulaEvaluationError(f"Fungsi '{fn_name}' memerlukan minimal 1 argumen.")
        try:
            return float(SAFE_MATH_FUNCTIONS[fn_name](*args))
        except Exception as exc:
            raise FormulaEvaluationError(f"Error menjalankan {fn_name}(): {exc}")

    raise FormulaEvaluationError(f"Sintaks ekspresi tidak diizinkan: {type(node).__name__}")


def safe_eval_math(expr: Any, context: Dict[str, Any]) -> float:
    """Safely evaluates a numeric literal or math expression against batch context."""
    if expr is None:
        return 0.0
    if isinstance(expr, (int, float)) and not isinstance(expr, bool):
        return float(expr)

    text_expr = str(expr).strip()
    if not text_expr:
        return 0.0
    if len(text_expr) > 500:
        raise FormulaEvaluationError("Panjang ekspresi matematika melebihi batas (500 karakter).")

    # Normalize friendly UI symbols (× -> *, ÷ -> /, comma decimal? keep comma for function args!)
    text_expr = text_expr.replace("×", "*").replace("÷", "/")

    # Build numeric variable lookup (also accept numeric strings from context)
    numeric_vars: Dict[str, float] = {}
    for k, v in (context or {}).items():
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            numeric_vars[k] = float(v)
        elif isinstance(v, str):
            try:
                numeric_vars[k] = float(v)
            except ValueError:
                pass
    # Ensure all standard numeric variables default to 0.0 if missing
    for k in NUMERIC_VARIABLE_KEYS:
        numeric_vars.setdefault(k, 0.0)

    try:
        tree = ast.parse(text_expr, mode="eval")
    except SyntaxError as exc:
        raise FormulaEvaluationError(f"Kesalahan sintaks rumus '{text_expr}': {exc.msg}")

    val = _eval_ast_node(tree, numeric_vars)
    if math.isnan(val) or math.isinf(val):
        raise FormulaEvaluationError("Hasil perhitungan tidak valid (NaN/Infinity).")
    return val


# =============================================================================
# 4. BATCH CONTEXT BUILDER
# =============================================================================

def _to_float(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _extract_machine_vars_from_profile(prof: Optional[Dict[str, Any]]) -> Dict[str, float]:
    """Maps decoded machine_profile.json fields into formula context `machine_*` numeric variables."""
    if not isinstance(prof, dict):
        return {}
    tanks = prof.get("tanks") if isinstance(prof.get("tanks"), dict) else {}
    dt1 = tanks.get("dt1") if isinstance(tanks.get("dt1"), dict) else {}
    dt2 = tanks.get("dt2") if isinstance(tanks.get("dt2"), dict) else {}
    st1 = tanks.get("stock_tank") if isinstance(tanks.get("stock_tank"), dict) else {}

    raw_map = {
        "machine_capacity_kg": prof.get("capacity_kg"),
        "machine_min_load_kg": prof.get("min_load_kg"),
        "machine_min_fill_l": prof.get("min_fill_l"),
        "machine_max_fill_l": prof.get("max_fill_l"),
        "machine_max_liquor_ratio": prof.get("max_liquor_ratio"),
        "machine_max_temp_c": prof.get("max_temp_c"),
        "machine_winch_max_speed": prof.get("winch_max_speed"),
        "machine_max_pressure_bar": prof.get("max_diff_pressure_bar"),
        "machine_seam_count": prof.get("seam_quantity"),
        "machine_dt1_max_l": dt1.get("max_fill_l"),
        "machine_dt2_max_l": dt2.get("max_fill_l"),
        "machine_st1_max_l": st1.get("max_fill_l"),
        "machine_tanks_count": prof.get("tanks_count"),
    }
    out: Dict[str, float] = {}
    for k, v in raw_map.items():
        if v is not None and v != "":
            try:
                out[k] = float(v)
            except (TypeError, ValueError):
                pass
    return out


def load_machine_config_vars(machine_no: Optional[str]) -> Dict[str, float]:
    """
    Loads formula `machine_*` summary variables AND all dynamic `MACHCONF.CNF` parameters
    (`mc_p<id>` Cat 20, `mc_t<id>` Cat 19, `mc_s<id>` Cat 31) from
    WORKSPACE_PROGRAM_MESIN/MESIN_<ID>/02_CONFIG_SIAP_PAKAI/.
    """
    if not machine_no:
        return {}
    try:
        import os
        from .machine_config_service import WORKSPACE_BASE, normalize_folder_name
        dec_dir = os.path.join(
            WORKSPACE_BASE,
            normalize_folder_name(str(machine_no)),
            "02_CONFIG_SIAP_PAKAI",
        )
        out: Dict[str, float] = {}
        prof_path = os.path.join(dec_dir, "machine_profile.json")
        if os.path.isfile(prof_path):
            with open(prof_path, "r", encoding="utf-8") as f:
                out.update(_extract_machine_vars_from_profile(json.load(f)))

        mc_path = os.path.join(dec_dir, "machconf_info.json")
        if os.path.isfile(mc_path):
            with open(mc_path, "r", encoding="utf-8") as f:
                mc_info = json.load(f)
            for section, prefix in (
                ("machine_parameters", "mc_p"),
                ("machine_timers", "mc_t"),
                ("system_parameters", "mc_s"),
            ):
                entries = mc_info.get(section) or {}
                if isinstance(entries, dict):
                    for pid_str, meta in entries.items():
                        if isinstance(meta, dict) and meta.get("value") is not None:
                            try:
                                out[f"{prefix}{pid_str}"] = float(meta["value"])
                            except (TypeError, ValueError):
                                pass
            ctrl_entries = mc_info.get("controllers_calibration") or {}
            if isinstance(ctrl_entries, dict):
                for ckey, cmeta in ctrl_entries.items():
                    if not isinstance(cmeta, dict):
                        continue
                    for idx_v, val in enumerate(cmeta.get("values") or [], start=1):
                        try:
                            out[f"mc_c{ckey}_{idx_v}"] = float(val)
                        except (TypeError, ValueError):
                            pass
            lvl_entries = mc_info.get("level_calibration_curves") or {}
            if isinstance(lvl_entries, dict):
                for lkey, lmeta in lvl_entries.items():
                    if not isinstance(lmeta, dict):
                        continue
                    pts = lmeta.get("points") or []
                    if pts:
                        try:
                            out[f"mc_lvl{lkey}_max"] = max(float(pt.get("volume_l", 0)) for pt in pts if isinstance(pt, dict))
                        except (TypeError, ValueError):
                            pass
        return out
    except Exception:
        return {}


def load_machine_config_catalog(machine_no: Optional[str]) -> List[Dict[str, Any]]:
    """
    Returns full selectable catalog of MACHCONF.CNF parameters (Cat 20, Cat 19, Cat 31)
    for a machine, with exact labels and live values.
    """
    if not machine_no:
        return []
    try:
        import os
        from .machine_config_service import WORKSPACE_BASE, normalize_folder_name
        mc_path = os.path.join(
            WORKSPACE_BASE,
            normalize_folder_name(str(machine_no)),
            "02_CONFIG_SIAP_PAKAI",
            "machconf_info.json",
        )
        if not os.path.isfile(mc_path):
            return []
        with open(mc_path, "r", encoding="utf-8") as f:
            mc_info = json.load(f)

        items: List[Dict[str, Any]] = []
        section_specs = (
            ("machine_parameters", "mc_p", "Machine Parameters (Cat 20)"),
            ("machine_timers", "mc_t", "Timers & Valves (Cat 19)"),
            ("system_parameters", "mc_s", "System Parameters (Cat 31)"),
        )
        for section, prefix, group_label in section_specs:
            entries = mc_info.get(section) or {}
            if not isinstance(entries, dict):
                continue
            for pid_str in sorted(entries.keys(), key=lambda x: int(x) if str(x).isdigit() else 9999):
                meta = entries[pid_str]
                if not isinstance(meta, dict):
                    continue
                name = str(meta.get("name") or "").strip()
                if not name or name.lower() in ("reserved", "not used"):
                    continue
                val = meta.get("value")
                items.append({
                    "key": f"{prefix}{pid_str}",
                    "id": meta.get("id", pid_str),
                    "label": name,
                    "value": val,
                    "group": group_label,
                })
        ctrl_entries = mc_info.get("controllers_calibration") or {}
        if isinstance(ctrl_entries, dict):
            for ckey in sorted(ctrl_entries.keys()):
                cmeta = ctrl_entries[ckey]
                if not isinstance(cmeta, dict):
                    continue
                cname = str(cmeta.get("name") or f"Controller {ckey}").strip()
                if not cname or cname.lower() in ("reserved", "not used"):
                    continue
                for idx_v, val in enumerate(cmeta.get("values") or [], start=1):
                    items.append({
                        "key": f"mc_c{ckey}_{idx_v}",
                        "id": f"{ckey}.{idx_v}",
                        "label": f"{cname} [#{idx_v}]",
                        "value": val,
                        "group": "Controller & Sensor Calibration (Cat 18)",
                    })
        lvl_entries = mc_info.get("level_calibration_curves") or {}
        if isinstance(lvl_entries, dict):
            for lkey in sorted(lvl_entries.keys(), key=lambda x: int(x) if str(x).isdigit() else 9999):
                lmeta = lvl_entries[lkey]
                if not isinstance(lmeta, dict):
                    continue
                lname = str(lmeta.get("name") or f"Niveaumat {lkey}").strip()
                pts = lmeta.get("points") or []
                if pts:
                    max_vol = max(float(pt.get("volume_l", 0)) for pt in pts if isinstance(pt, dict))
                    items.append({
                        "key": f"mc_lvl{lkey}_max",
                        "id": lkey,
                        "label": f"{lname} (Max Volume)",
                        "value": round(max_vol, 2),
                        "group": "Level Calibration (Cat 75)",
                    })
        return items
    except Exception:
        return []


def _color_digit(color_code: Any, pos: int) -> float:
    """Mid(RTrim(code), pos, 1) as number; 0 when missing or non-digit."""
    s = str(color_code or "").rstrip()
    if len(s) >= pos and s[pos - 1].isdigit():
        return float(s[pos - 1])
    return 0.0


def build_batch_context(
    batch_dict: Dict[str, Any],
    machine_capacity_kg: Optional[float] = None,
    machine_no: Optional[str] = None,
    machine_profile: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Builds a normalized evaluation context from batch inputs and machine config (MACHCONF.CNF)."""
    b = batch_dict or {}
    target_mach = machine_no or b.get("machine_no")
    mc_vars = (
        _extract_machine_vars_from_profile(machine_profile)
        if machine_profile is not None
        else load_machine_config_vars(target_mach)
    )

    def _resolve_machine_var(key: str, fallback: float) -> float:
        if b.get(key) is not None and b.get(key) != "":
            return _to_float(b.get(key), fallback)
        if key in mc_vars:
            return mc_vars[key]
        return fallback

    weight = _to_float(b.get("fabric_weight_kg"), 350.0)
    lr = _to_float(b.get("liquor_ratio"), 8.0)
    total_water = _to_float(b.get("total_water_l"), round(weight * lr, 2))
    if total_water <= 0 and weight > 0 and lr > 0:
        total_water = round(weight * lr, 2)

    if b.get("machine_capacity_kg") is not None and b.get("machine_capacity_kg") != "":
        cap = _to_float(b.get("machine_capacity_kg"), 350.0)
    elif "machine_capacity_kg" in mc_vars:
        cap = mc_vars["machine_capacity_kg"]
    elif machine_capacity_kg is not None:
        cap = _to_float(machine_capacity_kg, 350.0)
    else:
        cap = 350.0

    load_pct = round((weight / cap) * 100.0, 2) if cap > 0 else 100.0

    # Derive fabric_type fallback from article if fabric_type not explicitly set
    raw_fabric_type = str(b.get("fabric_type") or "").strip().upper()
    article_str = str(b.get("article") or "").strip()
    if not raw_fabric_type and article_str:
        art_up = article_str.upper()
        for ft in ("POLYESTER", "COTTON", "RAYON", "SPANDEX", "NYLON", "CVC", "TC", "T/R"):
            if ft in art_up:
                raw_fabric_type = ft
                break

    redye_raw = b.get("redye", 0)
    redye_count = int(_to_float(redye_raw, 0.0)) if str(redye_raw).strip().isdigit() else (1 if str(redye_raw).strip().lower() in ("true", "ya", "yes") else 0)
    redye_str = "1" if redye_count >= 1 or str(redye_raw).strip().lower() in ("true", "ya", "yes") else "0"

    # Parse color_rgb (either direct int or derived from color_hex)
    color_rgb_val = 0.0
    if b.get("color_rgb") is not None and b.get("color_rgb") != "":
        color_rgb_val = _to_float(b.get("color_rgb"), 0.0)
    elif b.get("color_hex"):
        hx = str(b.get("color_hex")).strip().lstrip("#")
        if len(hx) == 6:
            try:
                color_rgb_val = float(int(hx[0:2], 16) | (int(hx[2:4], 16) << 8) | (int(hx[4:6], 16) << 16))
            except ValueError:
                color_rgb_val = 0.0

    # Parse OrgaTEX Parameter1..20 from parameters dict, parameters_json, or direct keys
    raw_params: Dict[str, Any] = {}
    if isinstance(b.get("parameters"), dict):
        raw_params = b.get("parameters") or {}
    elif isinstance(b.get("parameters_json"), str) and b.get("parameters_json", "").strip():
        try:
            parsed_p = json.loads(b["parameters_json"])
            if isinstance(parsed_p, dict):
                raw_params = parsed_p
        except Exception:
            raw_params = {}

    param_slots: Dict[str, float] = {f"parameter_{i}": 0.0 for i in range(1, 21)}
    param_slots["parameter_1"] = weight
    for pk, pv in raw_params.items():
        if pv is None or pv == "":
            continue
        try:
            slot = int(str(pk).strip().lower().replace("parameter", "").replace("_", ""))
            if 1 <= slot <= 20:
                param_slots[f"parameter_{slot}"] = _to_float(pv, 0.0)
        except (ValueError, TypeError):
            continue
    for i in range(1, 21):
        for alias in (f"parameter_{i}", f"Parameter{i}", f"parameter{i}"):
            if b.get(alias) is not None and b.get(alias) != "":
                param_slots[f"parameter_{i}"] = _to_float(b.get(alias), 0.0)

    ctx = {
        "fabric_weight_kg": weight,
        "liquor_ratio": lr,
        "total_water_l": total_water,
        "fabric_length": _to_float(b.get("fabric_length"), 200.0),
        "fabric_gsm": _to_float(b.get("fabric_gsm"), 180.0),
        "chamber_count": _to_float(b.get("chamber_count"), 1.0),
        "machine_capacity_kg": cap,
        "load_percent": load_pct,
        # Machine config summary variables (from MACHCONF.CNF / machine_profile.json)
        "machine_min_load_kg": _resolve_machine_var("machine_min_load_kg", 0.0),
        "machine_min_fill_l": _resolve_machine_var("machine_min_fill_l", 500.0),
        "machine_max_fill_l": _resolve_machine_var("machine_max_fill_l", 6000.0),
        "machine_max_liquor_ratio": _resolve_machine_var("machine_max_liquor_ratio", 9.0),
        "machine_max_temp_c": _resolve_machine_var("machine_max_temp_c", 135.0),
        "machine_winch_max_speed": _resolve_machine_var("machine_winch_max_speed", 350.0),
        "machine_max_pressure_bar": _resolve_machine_var("machine_max_pressure_bar", 3.0),
        "machine_seam_count": _resolve_machine_var("machine_seam_count", 2.0),
        "machine_dt1_max_l": _resolve_machine_var("machine_dt1_max_l", 450.0),
        "machine_dt2_max_l": _resolve_machine_var("machine_dt2_max_l", 450.0),
        "machine_st1_max_l": _resolve_machine_var("machine_st1_max_l", 3000.0),
        "machine_tanks_count": _resolve_machine_var("machine_tanks_count", 2.0),
        # Categorical / Text
        "fabric_type": raw_fabric_type,
        "color_shade": str(b.get("color_shade") or "").strip().upper(),
        "dye_type": str(b.get("dye_type") or "").strip().upper(),
        "redye": redye_str,
        "redye_count": float(redye_count),
        "article": article_str,
        "color_name": str(b.get("color_name") or "").strip(),
        "color_code": str(b.get("color_code") or "").strip(),
        "customer": str(b.get("customer") or "").strip(),
        "quality_no": str(b.get("quality_no") or article_str or "").strip(),
        "color_digit4": _color_digit(b.get("color_code"), 4),
        "group_no": _to_float(b.get("group_no"), 1.0),
        # OrgaTEX Batch Metadata
        "batch_no": str(b.get("batch_no") or "").strip(),
        "program_no": _to_float(b.get("program_no"), 1.0),
        "procedure_no": str(b.get("procedure_no") or b.get("recipe_name") or "").strip(),
        "note1": str(b.get("note1") or "").strip(),
        "color_rgb": color_rgb_val,
        "import_state": _to_float(b.get("import_state"), 0.0),
        "type_of_procedure_no": _to_float(b.get("type_of_procedure_no"), 1.0),
        "process_type_1": _to_float(b.get("process_type_1"), 1.0),
        "process_type_2": _to_float(b.get("process_type_2"), 1.0),
        **param_slots,
    }
    # Inject all dynamic MACHCONF parameters (mc_p*, mc_t*, mc_s*, mc_c*, mc_lvl*)
    for k, v in mc_vars.items():
        if k.startswith(("mc_p", "mc_t", "mc_s", "mc_c", "mc_lvl")) and k not in ctx:
            ctx[k] = v
    for k, v in b.items():
        if isinstance(k, str) and k.startswith(("mc_p", "mc_t", "mc_s", "mc_c", "mc_lvl")) and v is not None and v != "":
            ctx[k] = _to_float(v, 0.0)
    return ctx


# =============================================================================
# 5. CONDITION & FORMULA EVALUATOR (ALL 4 TYPES × SINGLE/MULTI OUTPUTS)
# =============================================================================

def _apply_condition_slice(actual: Any, cond: Dict[str, Any]) -> Tuple[Any, bool, bool]:
    """Optional Mid/Left/Right/Len + Trim transform for dynamic substring/length checks."""
    mode = str(cond.get("slice_mode") or "").strip().lower()
    raw_start = cond.get("slice_start")
    if not mode:
        if raw_start is None or str(raw_start).strip() == "":
            return actual, False, False
        mode = "mid"

    if mode not in ("mid", "left", "right", "len"):
        return actual, False, False

    trim_mode = str(cond.get("slice_trim") or "rtrim").strip().lower()
    s = "" if actual is None else str(actual)
    if trim_mode == "rtrim":
        s = s.rstrip()
    elif trim_mode == "ltrim":
        s = s.lstrip()
    elif trim_mode == "trim":
        s = s.strip()

    if mode == "len":
        return float(len(s)), True, True

    raw_len = cond.get("slice_len")
    try:
        length = int(raw_len) if raw_len is not None and str(raw_len).strip() != "" else 1
    except (TypeError, ValueError):
        length = 1
    if length < 1:
        length = 1

    if mode == "left":
        return s[:length], True, False
    if mode == "right":
        return s[-length:] if length <= len(s) else s, True, False

    # mode == "mid"
    try:
        start = int(raw_start) if raw_start is not None and str(raw_start).strip() != "" else 1
    except (TypeError, ValueError):
        return actual, False, False
    if start < 1:
        return actual, False, False
    idx = start - 1
    return s[idx : idx + length], True, False


def _eval_condition(cond: Dict[str, Any], context: Dict[str, Any]) -> bool:
    var_key = str(cond.get("var") or "").strip()
    op = str(cond.get("op") or "==").strip().lower()
    target = cond.get("value")
    target2 = cond.get("value2")

    actual, was_sliced, force_num = _apply_condition_slice(context.get(var_key), cond)
    is_numeric_var = force_num or ((var_key in NUMERIC_VARIABLE_KEYS) and not was_sliced)

    if is_numeric_var or op in (">", ">=", "<", "<=", "between"):
        a_num = _to_float(actual, 0.0)

        def _resolve_num_target(raw_t: Any, default_v: float = 0.0) -> float:
            if raw_t is None or raw_t == "":
                return default_v
            if isinstance(raw_t, (int, float)) and not isinstance(raw_t, bool):
                return float(raw_t)
            s_t = str(raw_t).strip()
            try:
                return float(s_t)
            except ValueError:
                try:
                    return safe_eval_math(s_t, context)
                except Exception:
                    return default_v

        t_num = _resolve_num_target(target, 0.0)
        if op == ">":
            return a_num > t_num
        if op == ">=":
            return a_num >= t_num
        if op == "<":
            return a_num < t_num
        if op == "<=":
            return a_num <= t_num
        if op in ("==", "=", "equals"):
            return abs(a_num - t_num) < 1e-9
        if op in ("!=", "<>", "not_equals"):
            return abs(a_num - t_num) >= 1e-9
        if op == "between":
            t2_num = _resolve_num_target(target2, t_num)
            lo, hi = (t_num, t2_num) if t_num <= t2_num else (t2_num, t_num)
            return lo <= a_num <= hi
        return False

    # Text / Select comparison (case-insensitive)
    a_str = str(actual or "").strip().upper()
    t_str = str(target or "").strip().upper()

    if op in ("==", "=", "equals"):
        return a_str == t_str
    if op in ("!=", "<>", "not_equals"):
        return a_str != t_str
    if op == "contains":
        if not t_str:
            return False
        tokens = [tok.strip() for tok in t_str.split(",") if tok.strip()]
        return any(tok in a_str for tok in tokens)
    if op == "not_contains":
        if not t_str:
            return True
        tokens = [tok.strip() for tok in t_str.split(",") if tok.strip()]
        return all(tok not in a_str for tok in tokens)
    if op == "contains_not_first":
        # VB: InStr(1, text, token) > 1  (found, but not at position 1)
        tokens = [tok.strip() for tok in t_str.split(",") if tok.strip()]
        return any(a_str.find(tok) > 0 for tok in tokens)
    if op == "starts_with":
        return a_str.startswith(t_str) if t_str else False
    if op == "in":
        tokens = [tok.strip() for tok in t_str.split(",") if tok.strip()]
        return a_str in tokens
    return False


def _postprocess_value(
    raw_val: float,
    decimal_places: Optional[int],
    min_val: Optional[float],
    max_val: Optional[float]
) -> Tuple[float, bool]:
    clamped = False
    val = float(raw_val)
    if min_val is not None and val < float(min_val):
        val = float(min_val)
        clamped = True
    if max_val is not None and val > float(max_val):
        val = float(max_val)
        clamped = True
    dp = 1 if decimal_places is None else max(0, min(4, int(decimal_places)))
    val = round(val, dp)
    if dp == 0:
        val = float(int(round(val)))
    return val, clamped


def _normalize_outputs_spec(formula: Dict[str, Any]) -> List[Dict[str, Any]]:
    outputs = formula.get("outputs")
    if isinstance(outputs, str):
        try:
            outputs = json.loads(outputs)
        except Exception:
            outputs = None
    if isinstance(outputs, list) and len(outputs) > 0:
        return outputs
    return [{
        "key": "value",
        "label": formula.get("name") or "Hasil",
        "unit": formula.get("unit") or "",
        "decimal_places": formula.get("decimal_places", 1),
        "min_value": formula.get("min_value"),
        "max_value": formula.get("max_value"),
        "default_fallback": formula.get("default_fallback", 0.0),
        "default_param_slot": 1
    }]


def evaluate_formula(formula: Dict[str, Any], context: Dict[str, Any]) -> Dict[str, Any]:
    """
    Evaluates a formula dict against a batch context dict.
    Returns structured result supporting both SINGLE and MULTI output modes.
    """
    f_type = str(formula.get("formula_type") or "MATH").upper()
    out_mode = str(formula.get("output_mode") or "SINGLE").upper()
    outputs_spec = _normalize_outputs_spec(formula)

    definition = formula.get("definition")
    if definition is None and formula.get("definition_json"):
        definition = json.loads(formula["definition_json"])
    if isinstance(definition, str):
        definition = json.loads(definition)
    definition = definition or {}

    matched_idx: Optional[int] = None
    matched_label: str = ""
    expr_map: Dict[str, Any] = {}

    if f_type == "MATH":
        matched_idx = 0
        matched_label = "Rumus Matematika"
        if out_mode == "MULTI":
            expr_map = dict(definition.get("expressions") or {})
        else:
            expr_map = {outputs_spec[0]["key"]: definition.get("expression", "0")}

    elif f_type == "IF_ELSE":
        rules = definition.get("rules") or []
        found = False
        for idx, rule in enumerate(rules):
            conds = rule.get("conditions") or []
            logic = str(rule.get("logic") or "AND").upper()
            if not conds:
                continue
            results = [_eval_condition(c, context) for c in conds]
            passed = all(results) if logic == "AND" else any(results)
            if passed:
                matched_idx = idx
                matched_label = rule.get("label") or f"Kondisi #{idx + 1}"
                if out_mode == "MULTI":
                    expr_map = dict(rule.get("outputs") or {})
                else:
                    expr_map = {outputs_spec[0]["key"]: rule.get("result_expr", "0")}
                found = True
                break
        if not found:
            matched_idx = -1
            matched_label = "Selain Itu (ELSE / Default)"
            if out_mode == "MULTI":
                expr_map = dict(definition.get("else_outputs") or {})
            else:
                expr_map = {outputs_spec[0]["key"]: definition.get("else_expr", "0")}

    elif f_type == "RANGE_TABLE":
        input_var = str(definition.get("input_var") or "fabric_weight_kg").strip()
        actual_num = _to_float(context.get(input_var), 0.0)
        rows = definition.get("rows") or []
        found = False
        for idx, row in enumerate(rows):
            r_min = row.get("min")
            r_max = row.get("max")
            min_ok = True if (r_min is None or r_min == "") else (actual_num >= _to_float(r_min))
            max_ok = True if (r_max is None or r_max == "") else (actual_num <= _to_float(r_max))
            if min_ok and max_ok:
                matched_idx = idx
                matched_label = row.get("label") or f"Rentang #{idx + 1} ({r_min if r_min is not None else '-∞'}..{r_max if r_max is not None else '∞'})"
                if out_mode == "MULTI":
                    expr_map = dict(row.get("outputs") or {})
                else:
                    expr_map = {outputs_spec[0]["key"]: row.get("result_expr", "0")}
                found = True
                break
        if not found:
            matched_idx = -1
            matched_label = "Di luar rentang (Default)"
            if out_mode == "MULTI":
                expr_map = dict(definition.get("default_outputs") or {})
            else:
                expr_map = {outputs_spec[0]["key"]: definition.get("default_expr", "0")}

    elif f_type == "LOOKUP_TABLE":
        input_var = str(definition.get("input_var") or "fabric_type").strip()
        default_mode = str(definition.get("match_mode") or "contains").lower()
        actual_str = str(context.get(input_var) or "").strip().upper()
        rows = definition.get("rows") or []
        found = False
        for idx, row in enumerate(rows):
            raw_vals = str(row.get("match_values") or "").strip().upper()
            if not raw_vals:
                continue
            tokens = [t.strip() for t in raw_vals.split(",") if t.strip()]
            mode = str(row.get("match_mode") or default_mode).lower()
            if mode == "equals":
                is_match = actual_str in tokens
            else:
                is_match = any(tok in actual_str for tok in tokens)
            if is_match:
                matched_idx = idx
                matched_label = row.get("label") or f"Cocok '{row.get('match_values')}'"
                if out_mode == "MULTI":
                    expr_map = dict(row.get("outputs") or {})
                else:
                    expr_map = {outputs_spec[0]["key"]: row.get("result_expr", "0")}
                found = True
                break
        if not found:
            matched_idx = -1
            matched_label = "Lainnya (Default)"
            if out_mode == "MULTI":
                expr_map = dict(definition.get("default_outputs") or {})
            else:
                expr_map = {outputs_spec[0]["key"]: definition.get("default_expr", "0")}
    else:
        raise FormulaEvaluationError(f"Tipe formula tidak dikenal: '{f_type}'")

    # Evaluate every output slot safely
    evaluated_values: Dict[str, Dict[str, Any]] = {}
    any_clamped = False
    for spec in outputs_spec:
        o_key = spec["key"]
        expr = expr_map.get(o_key)
        if expr is None or str(expr).strip() == "":
            raw_v = _to_float(spec.get("default_fallback"), _to_float(formula.get("default_fallback"), 0.0))
        else:
            raw_v = safe_eval_math(expr, context)

        dp = spec.get("decimal_places", formula.get("decimal_places", 1))
        mn = spec.get("min_value", formula.get("min_value") if out_mode == "SINGLE" else None)
        mx = spec.get("max_value", formula.get("max_value") if out_mode == "SINGLE" else None)
        final_v, was_clamped = _postprocess_value(raw_v, dp, mn, mx)
        if was_clamped:
            any_clamped = True

        evaluated_values[o_key] = {
            "key": o_key,
            "label": spec.get("label") or o_key,
            "unit": spec.get("unit") or (formula.get("unit") if out_mode == "SINGLE" else ""),
            "raw_value": round(raw_v, 4),
            "value": final_v,
            "clamped": was_clamped,
            "expression": str(expr if expr is not None else ""),
            "default_param_slot": spec.get("default_param_slot")
        }

    first_key = outputs_spec[0]["key"]
    primary_val = evaluated_values[first_key]["value"]

    return {
        "output_mode": out_mode,
        "value": primary_val,
        "values": evaluated_values,
        "matched_rule_index": matched_idx,
        "matched_label": matched_label,
        "clamped": any_clamped,
        "error": None
    }


def validate_formula_definition(
    formula_type: str,
    output_mode: str,
    definition: Dict[str, Any],
    outputs: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """Validates a formula definition by running a dry-run evaluation against sample batch data."""
    sample_ctx = build_batch_context({v["key"]: v["sample"] for v in BATCH_VARIABLES_CATALOG})
    dummy = {
        "formula_type": formula_type,
        "output_mode": output_mode,
        "definition": definition,
        "outputs": outputs,
        "decimal_places": 1,
        "default_fallback": 0.0,
    }
    # Also validate every branch's expressions so syntax errors in non-matching branches are caught!
    f_type = str(formula_type or "MATH").upper()
    out_mode = str(output_mode or "SINGLE").upper()

    exprs_to_check: List[Any] = []
    if f_type == "MATH":
        if out_mode == "MULTI":
            exprs_to_check.extend((definition.get("expressions") or {}).values())
        else:
            exprs_to_check.append(definition.get("expression", "0"))
    elif f_type == "IF_ELSE":
        for r in (definition.get("rules") or []):
            if out_mode == "MULTI":
                exprs_to_check.extend((r.get("outputs") or {}).values())
            else:
                exprs_to_check.append(r.get("result_expr", "0"))
        if out_mode == "MULTI":
            exprs_to_check.extend((definition.get("else_outputs") or {}).values())
        else:
            exprs_to_check.append(definition.get("else_expr", "0"))
    elif f_type in ("RANGE_TABLE", "LOOKUP_TABLE"):
        for r in (definition.get("rows") or []):
            if out_mode == "MULTI":
                exprs_to_check.extend((r.get("outputs") or {}).values())
            else:
                exprs_to_check.append(r.get("result_expr", "0"))
        if out_mode == "MULTI":
            exprs_to_check.extend((definition.get("default_outputs") or {}).values())
        else:
            exprs_to_check.append(definition.get("default_expr", "0"))
    else:
        raise FormulaEvaluationError(f"Tipe formula tidak valid: '{f_type}'")

    for expr in exprs_to_check:
        if expr is not None and str(expr).strip() != "":
            safe_eval_math(expr, sample_ctx)

    return evaluate_formula(dummy, sample_ctx)


# =============================================================================
# 6. PROGRAM STEP RESOLUTION FOR BATCH COMPILATION
# =============================================================================

def resolve_program_steps_for_batch(
    steps: List[Dict[str, Any]],
    formula_map: Dict[int, Dict[str, Any]],
    context: Dict[str, Any]
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Returns (resolved_steps, resolved_items).
    Each StepFunction may contain `param_formulas`:
      { "0": 12, "1": {"formula_id": 15, "output_key": "gradient"} }
    """
    resolved_steps = copy.deepcopy(steps or [])
    resolved_items: List[Dict[str, Any]] = []
    eval_cache: Dict[int, Dict[str, Any]] = {}

    for step in resolved_steps:
        step_no = step.get("step_no")
        step_label = step.get("label") or ""
        for fn in step.get("functions") or []:
            pf_map = fn.get("param_formulas") or {}
            tp_map = fn.get("treatment_params") or {}
            if not pf_map and not tp_map:
                continue
            params = list(fn.get("params") or [])
            changed = False
            handled_indices = set()

            for p_idx_str, binding in pf_map.items():
                if binding is None:
                    continue
                try:
                    p_idx = int(p_idx_str)
                except (TypeError, ValueError):
                    continue

                if isinstance(binding, dict):
                    f_id = binding.get("formula_id")
                    out_key = binding.get("output_key")
                else:
                    f_id = binding
                    out_key = None

                if not f_id:
                    continue
                f_id_int = int(f_id)
                formula_dict = formula_map.get(f_id_int)
                if not formula_dict:
                    continue

                if f_id_int not in eval_cache:
                    try:
                        eval_cache[f_id_int] = evaluate_formula(formula_dict, context)
                    except Exception as exc:
                        eval_cache[f_id_int] = {
                            "value": _to_float(formula_dict.get("default_fallback"), 0.0),
                            "values": {},
                            "matched_label": f"Fallback (Error: {exc})",
                            "clamped": False,
                            "error": str(exc)
                        }

                res = eval_cache[f_id_int]
                values_dict = res.get("values") or {}
                if out_key and out_key in values_dict:
                    slot_res = values_dict[out_key]
                    computed_val = slot_res["value"]
                    out_label = slot_res.get("label") or out_key
                    out_unit = slot_res.get("unit") or ""
                    was_clamped = slot_res.get("clamped", False)
                else:
                    computed_val = res.get("value", 0.0)
                    first_slot = next(iter(values_dict.values()), {})
                    out_label = first_slot.get("label") or formula_dict.get("name") or ""
                    out_unit = first_slot.get("unit") or formula_dict.get("unit") or ""
                    was_clamped = res.get("clamped", False)

                while len(params) <= p_idx:
                    params.append(0.0)
                old_val = params[p_idx]
                params[p_idx] = float(computed_val)
                handled_indices.add(p_idx)
                changed = True

                resolved_items.append({
                    "step_no": step_no,
                    "step_label": step_label,
                    "function_id": fn.get("function_id"),
                    "function_name": fn.get("name") or f"F{fn.get('function_id')}",
                    "column": fn.get("column", 1),
                    "param_index": p_idx,
                    "param_slot": p_idx + 1,
                    "formula_id": f_id_int,
                    "formula_code": formula_dict.get("code", ""),
                    "formula_name": formula_dict.get("name", ""),
                    "output_key": out_key,
                    "output_label": out_label,
                    "unit": out_unit,
                    "fallback_value": old_val,
                    "computed_value": float(computed_val),
                    "matched_label": res.get("matched_label", ""),
                    "clamped": was_clamped,
                    "error": res.get("error")
                })

            for p_idx_str, slot_no in tp_map.items():
                try:
                    p_idx = int(p_idx_str)
                    slot_int = int(slot_no)
                except (TypeError, ValueError):
                    continue
                if p_idx in handled_indices:
                    continue
                ctx_key = f"parameter_{slot_int}"
                raw_batch_params = (context or {}).get("parameters") or {}
                has_explicit = str(slot_int) in raw_batch_params or (
                    ctx_key in (context or {}) and float(context.get(ctx_key) or 0) != 0.0
                )
                if not has_explicit:
                    continue
                computed_val = float(
                    raw_batch_params.get(str(slot_int), (context or {}).get(ctx_key, 0.0))
                )
                while len(params) <= p_idx:
                    params.append(0.0)
                old_val = params[p_idx]
                params[p_idx] = computed_val
                changed = True
                resolved_items.append({
                    "step_no": step_no,
                    "step_label": step_label,
                    "function_id": fn.get("function_id"),
                    "function_name": fn.get("name") or f"F{fn.get('function_id')}",
                    "column": fn.get("column", 1),
                    "param_index": p_idx,
                    "param_slot": p_idx + 1,
                    "formula_id": None,
                    "formula_code": f"P{slot_int}",
                    "formula_name": f"Parameter Batch #{slot_int}",
                    "output_key": None,
                    "output_label": f"Parameter {slot_int}",
                    "unit": "",
                    "fallback_value": old_val,
                    "computed_value": computed_val,
                    "matched_label": f"Dari parameter batch #{slot_int}",
                    "clamped": False,
                    "error": None,
                    "source": "batch_param",
                })

            if not changed:
                continue

            fn["params"] = params

            # Keep step summary synced for main function (column 1)
            if fn.get("column", 1) == 1:
                fid = fn.get("function_id")
                if fid == 141:
                    if len(params) > 0:
                        step["summary_temp"] = params[0]
                    if len(params) > 2:
                        step["summary_time_min"] = params[2]
                elif fid == 713 and len(params) > 1:
                    step["summary_water_l"] = params[1]

    return resolved_steps, resolved_items


# OrgaTEX legacy formula migration (13 formulas)
from .orgatex_legacy_formulas import LEGACY_FORMULA_TEMPLATES as _LEGACY_TPL  # noqa: E402
FORMULA_TEMPLATES.extend(_LEGACY_TPL)
