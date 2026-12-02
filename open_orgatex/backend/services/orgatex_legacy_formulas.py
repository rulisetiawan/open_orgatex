"""
13 formula OrgaTEX legacy (Formula Editor) yang dimigrasikan ke OpenOrgaTEX Formula Engine.
Dimuat ke FORMULA_TEMPLATES oleh formula_engine.py.

Catatan semantik: InStr(...) > 1 di VB -> op `contains_not_first`; InStr(...) > 0 -> `contains`.
"""

from typing import Any, Dict, List

QUALITY_HI = "16S, 18S, TWICE, TWIST"


def _out(key="value", label="Hasil", unit="", dp=0, lo=None, hi=None, fb=0, slot=1):
    return {"key": key, "label": label, "unit": unit, "decimal_places": dp,
            "min_value": lo, "max_value": hi, "default_fallback": fb, "default_param_slot": slot}


def _tpl(code, name, desc, ftype, definition, unit="", mode="SINGLE", outputs=None, dp=0, fb=0):
    return {
        "code": code, "name": name, "description": desc,
        "formula_type": ftype, "output_mode": mode,
        "target_function_id": None, "target_function_name": "",
        "unit": unit, "decimal_places": dp,
        "min_value": None, "max_value": None, "default_fallback": fb,
        "outputs": outputs or [_out(unit=unit, dp=dp, fb=fb)],
        "definition": definition,
    }


def _rule(label, var, op, value, result, logic="AND"):
    return {"label": label, "logic": logic,
            "conditions": [{"var": var, "op": op, "value": value}], "result_expr": result}


def _quality_rules(tokens_result, op="contains_not_first"):
    return [_rule(f"Quality {t}", "quality_no", op, t, r) for t, r in tokens_result]


def _quality_map(result, tokens=QUALITY_HI, op="contains_not_first"):
    return [_rule("Quality " + tokens, "quality_no", op, tokens, result)]


def _speed_rule(token, pump, nozzle, speed):
    return {"label": f"Quality {token}", "logic": "AND",
            "conditions": [{"var": "quality_no", "op": "contains_not_first", "value": token}],
            "outputs": {"pump": str(pump), "nozzle": str(nozzle), "speed": str(speed)}}


LEGACY_FORMULA_TEMPLATES: List[Dict[str, Any]] = [
    _tpl("OT-DOSINGTIME", "DosingTime", "ColorNo mengandung B atau M -> 25 else 20", "IF_ELSE", {
        "rules": [{"label": "Color B/M", "logic": "OR", "conditions": [
            {"var": "color_code", "op": "contains_not_first", "value": "B"},
            {"var": "color_code", "op": "contains_not_first", "value": "M"}], "result_expr": "25"}],
        "else_expr": "20"}, unit="min"),
    _tpl("OT-OVERFLOWCELUP", "OverflowCelup", "Digit ke-4 ColorNo <=5 -> 3; <=7 -> 10; else 15", "IF_ELSE", {
        "rules": [_rule("Digit4 <= 5", "color_digit4", "<=", 5, "3"),
                  _rule("Digit4 <= 7", "color_digit4", "<=", 7, "10")],
        "else_expr": "15"}),
    _tpl("OT-WATERLEVELNOFULL", "WaterLevelNoFull", "LiquorAmount - (P15+P16+P17+P18) - 50", "MATH", {
        "expression": "total_water_l - (parameter_15 + parameter_16 + parameter_17 + parameter_18) - 50"}, unit="L"),
    _tpl("OT-SCOURINGCOOLING", "Scouringcooling", "Suhu cooling scouring", "IF_ELSE", {
        "rules": _quality_map("103"), "else_expr": "96"}, unit="C"),
    _tpl("OT-TW-CUCI", "Tw_CUCI", "STRIPE -> 60; ColorNo tertentu -> 80; else 60", "IF_ELSE", {
        "rules": [_rule("Quality STRIPE", "quality_no", "contains", "STRIPE", "60"),
                  _rule("Color list", "color_code", "in",
                        "260000, 1200000, 220000, 230000, 270000, 280000, 1000000", "80")],
        "else_expr": "60"}),
    _tpl("OT-WATERSB", "WaterSB", "LiquorAmount - (3/2)*P15", "MATH", {
        "expression": "total_water_l - (3/2) * parameter_15"}, unit="L"),
    _tpl("OT-SCOURINGHEATING", "Scouringheating", "Suhu heating scouring", "IF_ELSE", {
        "rules": _quality_map("120"), "else_expr": "98"}, unit="C"),
    _tpl("OT-GRADIENSB", "GradienSB", "Gradien SB", "IF_ELSE", {
        "rules": _quality_map("2", tokens="16S, 18S, 20S, TWICE, TWIST"), "else_expr": "0"}),
    _tpl("OT-SCOURINGTIME", "ScouringTIME", "Waktu scouring", "IF_ELSE", {
        "rules": _quality_map("20", tokens="16S, TWIST, TWICE"), "else_expr": "30"}, unit="min"),
    _tpl("OT-TW-CELUP", "Tw_celup", "ColorNo tertentu -> 60 else 45", "IF_ELSE", {
        "rules": [_rule("Color list", "color_code", "in",
                        "1699031, 1699013, 266825, 1699014, 236702, 239902", "60")],
        "else_expr": "45"}),
    _tpl("OT-GRADIENCCR", "GradienCCR", "Gradien CCR (nested IF diratakan)", "IF_ELSE", {
        "rules": [
            _rule("Quality utama", "quality_no", "contains", "16S, 18S, 20S, TWICE, TWIST", "2"),
            {"label": "KSM/CMT + 24S", "logic": "AND", "conditions": [
                {"var": "customer", "op": "contains", "value": "KSM, CMT"},
                {"var": "quality_no", "op": "contains", "value": "24S"}], "result_expr": "2"}],
        "else_expr": "0"}),
    _tpl("OT-MACHCONST-GROUP", "MachineConstant by GroupNo",
         "GroupNo 4 -> konstanta mesin 54; grup lain -> 51", "IF_ELSE", {
        "rules": [_rule("Group 4", "group_no", "==", 4, "mc_p54")],
        "else_expr": "mc_p51"}, dp=1),
    _tpl("OT-CALCSPEEDPUMP", "CalcSpeedPump_Nozzle", "Pump (P13), Nozzle (P12), Winch speed", "IF_ELSE", {
        "rules": [_speed_rule("16S", 99, 55, 180), _speed_rule("18S", 100, 20, 200),
                  _speed_rule("TWICE", 100, 20, 180), _speed_rule("TWIST", 100, 20, 180),
                  _speed_rule("JOYBASIC", 98, 20, 180), _speed_rule("20S", 98, 45, 210),
                  _speed_rule("24S", 90, 40, 220), _speed_rule("30S", 90, 45, 230)],
        "else_outputs": {"pump": "95", "nozzle": "30", "speed": "220"}},
         mode="MULTI", outputs=[_out("pump", "Pump Speed (P13)", slot=13),
                                _out("nozzle", "Nozzle (P12)", slot=12),
                                _out("speed", "Winch Speed", "m/min", slot=1)]),
]
