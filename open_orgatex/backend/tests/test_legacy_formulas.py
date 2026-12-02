"""Tes 13 formula OrgaTEX legacy. Jalankan: python -m open_orgatex.backend.tests.test_legacy_formulas"""
from open_orgatex.backend.services.formula_engine import (
    FORMULA_TEMPLATES, build_batch_context, evaluate_formula)

T = {t["code"]: t for t in FORMULA_TEMPLATES}
PROFILE = {"capacity_kg": 350}


def run(code, **b):
    ctx = build_batch_context(b, machine_profile=PROFILE)
    ctx.update({k: v for k, v in b.items() if k.startswith("mc_p")})
    r = evaluate_formula(T[code], ctx)
    return r


def val(code, **b):
    r = run(code, **b)
    v = r.get("values") or r.get("outputs") or r
    return r


base = dict(total_water_l=2800, parameter_15=100, parameter_16=200, parameter_17=50, parameter_18=30)

CASES = [
    ("OT-WATERLEVELNOFULL", base, 2370),
    ("OT-WATERSB", base, 2650),
    ("OT-SCOURINGCOOLING", dict(quality_no="30S RIB TWIST"), 103),
    ("OT-SCOURINGCOOLING", dict(quality_no="30S RIB"), 96),
    ("OT-SCOURINGHEATING", dict(quality_no="30S RIB TWIST"), 120),
    ("OT-SCOURINGHEATING", dict(quality_no="30S RIB"), 98),
    ("OT-SCOURINGTIME", dict(quality_no="30S TWICE"), 20),
    ("OT-SCOURINGTIME", dict(quality_no="30S"), 30),
    ("OT-GRADIENSB", dict(quality_no="30S 20S"), 2),
    ("OT-GRADIENSB", dict(quality_no="30S"), 0),
    ("OT-GRADIENCCR", dict(quality_no="24S", customer="KSM"), 2),
    ("OT-GRADIENCCR", dict(quality_no="24S", customer="ABC"), 0),
    ("OT-GRADIENCCR", dict(quality_no="30S TWIST"), 2),
    ("OT-TW-CELUP", dict(color_code="1699031"), 60),
    ("OT-TW-CELUP", dict(color_code="500000"), 45),
    ("OT-TW-CUCI", dict(color_code="260000", quality_no="30S"), 80),
    ("OT-TW-CUCI", dict(color_code="260000", quality_no="STRIPE"), 60),
    ("OT-TW-CUCI", dict(color_code="111"), 60),
    ("OT-DOSINGTIME", dict(color_code="X1B"), 25),
    ("OT-DOSINGTIME", dict(color_code="X1M"), 25),
    ("OT-DOSINGTIME", dict(color_code="1234"), 20),
    ("OT-OVERFLOWCELUP", dict(color_code="1235"), 3),
    ("OT-OVERFLOWCELUP", dict(color_code="1236"), 10),
    ("OT-OVERFLOWCELUP", dict(color_code="1239"), 15),
    ("OT-MACHCONST-GROUP", dict(group_no=4, mc_p54=54, mc_p51=51), 54),
    ("OT-MACHCONST-GROUP", dict(group_no=2, mc_p54=54, mc_p51=51), 51),
]


def first_value(r):
    for key in ("value", "values", "outputs"):
        if key in r:
            v = r[key]
            if isinstance(v, dict):
                v = next(iter(v.values()))
            if isinstance(v, dict):
                v = v.get("value")
            return v
    return r


if __name__ == "__main__":
    bad = 0
    for code, b, exp in CASES:
        got = first_value(run(code, **b))
        ok = got == exp
        bad += not ok
        print(("OK  " if ok else "FAIL"), code, b, "->", got, "expected", exp)
    r = run("OT-CALCSPEEDPUMP", quality_no="30S")
    print("CalcSpeed 30S:", r)
    r = run("OT-CALCSPEEDPUMP", quality_no="XYZ")
    print("CalcSpeed else:", r)
    raise SystemExit(1 if bad else 0)
