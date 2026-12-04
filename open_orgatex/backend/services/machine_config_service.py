"""
OpenOrgaTEX Machine Config Downloader & Decoder Service
Automatically retrieves controller configuration files (.CNF) from SETEX / SECOM 777 HMI
via FTP (Port 21) when a machine is added or manually synchronized.
"""

import os
import sys
import shutil
import json
import ftplib
import socket
import logging
import io
from pathlib import Path
from typing import Dict, List, Optional, Any
from datetime import datetime

from ..utils.secom_codec import parse_prg_binary

logger = logging.getLogger("orgatex.machine_config")

# Base paths
SERVICES_DIR = os.path.dirname(os.path.abspath(__file__))
BACKEND_DIR = os.path.abspath(os.path.join(SERVICES_DIR, ".."))
BACKEND_DATA_DIR = os.path.join(BACKEND_DIR, "data")
DA_TEX_ROOT = "/app/sc777ce_root" if os.path.isdir("/app/sc777ce_root/WORKSPACE_PROGRAM_MESIN") else os.path.abspath(os.path.join(BACKEND_DIR, "..", ".."))

WORKSPACE_BASE = os.path.join(DA_TEX_ROOT, "WORKSPACE_PROGRAM_MESIN")
TEMPLATE_DIR = os.path.join(WORKSPACE_BASE, "_TEMPLATE_MESIN_BARU")

BASELINE_FUNCTIONS = os.path.join(BACKEND_DATA_DIR, "typeconf_functions.json")
BASELINE_CONFTEXT = os.path.join(BACKEND_DATA_DIR, "conftext_aligned.json")

# Candidate remote directories on SETEX HMI
CANDIDATE_CONFIG_DIRS = [
    # SECOM 777
    "/Storage/sc777ce/Config",
    "/Storage/SC777CE/Config",
    "/storage/sc777ce/config",
    "\\Storage\\SC777CE\\Config",
    "\\storage\\sc777ce\\config",
    "/sc777ce/Config",
    "/Storage/sc777ce",
    "/Storage/SC777CE",
    # SECOM 797
    "/Flashdisk/SC797CE/Config",
    "/Flashdisk/sc797ce/Config",
    "/flashdisk/sc797ce/config",
    "/flashdisk/SC797CE/config",
    "\\Flashdisk\\SC797CE\\Config",
    "\\flashdisk\\sc797ce\\config",
    "/sc797ce/Config",
    "/Storage/SC797CE/Config",
    "/Flashdisk/SC797CE",
    "/flashdisk/sc797ce",
    # SECOM 757 / 737 (e.g. DONPRO)
    "/Storage/SC757CE/Config",
    "/Storage/sc757ce/Config",
    "/Flashdisk/SC757CE/Config",
    "/Flashdisk/sc757ce/Config",
    "/Storage/SC737CE/Config",
    "/Storage/sc737ce/Config",
    "/Flashdisk/SC737CE/Config",
    "/Flashdisk/sc737ce/Config",
    # Generic
    "/Config",
    "/CONFIG",
    "."
]

TARGET_CONFIG_FILES = [
    "TYPECONF.CNF",
    "CONFTEXT.CNF",
    "MACHCONF.CNF",
    "FNLEGEND.CNF",
    "TYPECONT.CNF",
    "TYPEFORM.CNF",
    "USERCONF.CNF",
    "PASSCODE.CNF"
]

def normalize_folder_name(machine_no: str) -> str:
    """Ensures folder name follows MESIN_<ID> convention."""
    clean = machine_no.strip().upper().replace(" ", "_")
    if not clean.startswith("MESIN_"):
        return f"MESIN_{clean}"
    return clean

def ensure_machine_workspace(machine_no: str) -> str:
    """Creates machine workspace from template if not existing, returns path."""
    folder_name = normalize_folder_name(machine_no)
    m_dir = os.path.join(WORKSPACE_BASE, folder_name)

    if not os.path.exists(m_dir):
        if os.path.exists(TEMPLATE_DIR):
            try:
                shutil.copytree(TEMPLATE_DIR, m_dir)
                logger.info(f"Initialized workspace for {folder_name} from template.")
            except Exception as e:
                logger.warning(f"Failed to copy template: {e}, creating manually.")
                os.makedirs(m_dir, exist_ok=True)
        else:
            os.makedirs(m_dir, exist_ok=True)

    # Ensure all 4 standardized subfolders exist
    os.makedirs(os.path.join(m_dir, "01_CONFIG_DARI_HMI"), exist_ok=True)
    os.makedirs(os.path.join(m_dir, "02_CONFIG_SIAP_PAKAI"), exist_ok=True)
    os.makedirs(os.path.join(m_dir, "03_CONTOH_PRG_DARI_HMI"), exist_ok=True)
    os.makedirs(os.path.join(m_dir, "04_HASIL_PROGRAM_CELUP"), exist_ok=True)

    return m_dir

def _decode_cnf_records(cnf_path: str, expected_len: Optional[int] = None) -> Dict[tuple, bytes]:
    """
    Decodes Btrieve RLE-compressed records from a SETEX .CNF file using CNFReader.
    Returns dict mapping (cat, sub, idx) -> raw_bytes.
    """
    import struct
    analisis_dir = os.path.join(DA_TEX_ROOT, "program", "Analisis")
    if analisis_dir not in sys.path:
        sys.path.append(analisis_dir)

    from cnf_decode import CNFReader
    reader = CNFReader(cnf_path)
    incoming = {f['next'] for f in reader.fragments.values() if f.get('next') and f['next'][1] != 255}
    allrecords: Dict[tuple, bytes] = {}
    for address in reader.fragments:
        if address in incoming:
            continue
        try:
            packed, _ = reader.chain(*address)
            raw, _ = reader.decompress(packed)
            if expected_len is not None and len(raw) != expected_len:
                continue
            if len(raw) >= 6:
                key = struct.unpack_from('<3H', raw)
                allrecords[key] = raw
        except Exception:
            continue
    return allrecords


def decode_typeconf_if_possible(
    typeconf_path: str,
    output_json_path: str,
    sample_prg_dir: Optional[str] = None
) -> bool:
    """
    Decodes raw TYPECONF.CNF to typeconf_functions.json strictly from TYPECONF.CNF
    (never from .AWL PLC logic files).
    Extracts:
      - functions (cat 3, sub 0): Function ID, name, parameter_count, parameter limits
      - parameters (cat 2, sub 0): Parameter definition ID, name, unit, scale
      - resources (cat 78): Column/Slot 1..8 definitions
      - groups (cat 1): Function groups & allowed lines/columns per Function ID
      - text_choices (cat 51): Discrete choices for mode-16 parameters
    Optionally enriches allowed `lines` from sample .PRG files in sample_prg_dir ONLY for
    Function IDs already defined in TYPECONF.CNF.
    """
    try:
        import struct
        import hashlib
        analisis_dir = os.path.join(DA_TEX_ROOT, "program", "Analisis")
        if analisis_dir not in sys.path:
            sys.path.append(analisis_dir)

        from cnf_decode import function as decode_fn, parameter as decode_param, txt as decode_txt

        allrecords = _decode_cnf_records(typeconf_path, expected_len=290)
        if not allrecords:
            raise ValueError("Tidak ada record 290-byte yang dapat didekode dari TYPECONF.CNF")

        funcs: Dict[str, Dict[str, Any]] = {}
        params: Dict[str, Dict[str, Any]] = {}
        resources: Dict[str, Dict[str, Any]] = {}
        groups: List[Dict[str, Any]] = []
        text_choices: Dict[str, List[Dict[str, Any]]] = {}

        for key, raw in allrecords.items():
            cat, sub, idx = key
            if cat == 3 and sub == 0:
                try:
                    fdata = decode_fn(raw)
                    fdata["lines"] = []
                    fdata["groups"] = []
                    funcs[str(idx)] = fdata
                except Exception:
                    continue
            elif cat == 2 and sub == 0:
                try:
                    params[str(idx)] = decode_param(raw)
                except Exception:
                    continue
            elif cat == 78:
                res_name = raw[27:48].split(b'\0', 1)[0].decode('cp437', errors='replace').strip()
                resources[str(idx)] = {
                    "id": idx,
                    "name": res_name or f"Slot {idx}",
                    "type": struct.unpack_from('<H', raw, 71)[0],
                    "disabled": bool(raw[76])
                }
            elif cat == 1:
                g_name = raw[27:48].split(b'\0', 1)[0].decode('cp437', errors='replace').strip()
                count = min(raw[76], 8)
                ids = list(struct.unpack_from('<8H', raw, 77))[:count]
                groups.append({
                    "name": g_name,
                    "line": raw[75],
                    "disabled": bool(raw[98]),
                    "ids": ids
                })
            elif cat == 51:
                group_id, val = struct.unpack_from('<Hf', raw, 48)
                t_str = decode_txt(raw[27:48])
                text_choices.setdefault(str(group_id), []).append({
                    "text": t_str,
                    "value": val,
                    "key": list(key)
                })

        # Map groups -> function lines & group names
        for fid_str, fdata in funcs.items():
            fid_int = int(fid_str)
            lines_set = {g["line"] for g in groups if not g["disabled"] and fid_int in g["ids"]}
            grp_names = [g["name"] for g in groups if not g["disabled"] and fid_int in g["ids"]]
            fdata["lines"] = sorted(lines_set)
            fdata["groups"] = grp_names

        # Enrich observed lines from machine's own .PRG files ONLY for functions defined in TYPECONF.CNF
        if sample_prg_dir and os.path.isdir(sample_prg_dir):
            for fname in sorted(os.listdir(sample_prg_dir)):
                if not fname.upper().endswith(".PRG"):
                    continue
                try:
                    with open(os.path.join(sample_prg_dir, fname), "rb") as pf:
                        b = pf.read()
                    if len(b) < 384 or b[:4] != bytes.fromhex("508fc2f5"):
                        continue
                    for off in range(384, len(b) - 64, 65):
                        line = b[off + 2]
                        if line:
                            fid_str = str(struct.unpack_from('<H', b, off + 4)[0])
                            if fid_str in funcs and line not in funcs[fid_str]["lines"]:
                                funcs[fid_str]["lines"] = sorted(set(funcs[fid_str]["lines"]) | {line})
                except Exception:
                    continue

        if funcs and params:
            with open(typeconf_path, "rb") as f_raw:
                cnf_sha = hashlib.sha256(f_raw.read()).hexdigest()

            export_data = {
                "functions": funcs,
                "parameters": params,
                "resources": resources,
                "groups": groups,
                "text_choices": text_choices,
                "cnf_sha256": cnf_sha,
                "source": os.path.basename(typeconf_path),
                "source_policy": "Function ID & parameters strictly decoded from Config/TYPECONF.CNF (never from .AWL PLC logic).",
                "generated_at": datetime.now().isoformat()
            }
            with open(output_json_path, "w", encoding="utf-8") as f:
                json.dump(export_data, f, indent=2, ensure_ascii=False)
            logger.info(
                f"Decoded TYPECONF.CNF: {len(funcs)} functions, {len(params)} parameters, "
                f"{len(resources)} resources, {len(groups)} groups, {len(text_choices)} text_choices."
            )
            return True
    except Exception as e:
        logger.warning(f"Direct CNF decoding encountered error: {e}. Using baseline fallback.")

    # Fallback to copying baseline only when TYPECONF.CNF cannot be decoded
    if not os.path.exists(output_json_path) and os.path.exists(BASELINE_FUNCTIONS):
        shutil.copy2(BASELINE_FUNCTIONS, output_json_path)
        return True
    return False


def decode_typeconf_alarms_if_possible(typeconf_path: str, output_json_path: str) -> bool:
    """
    Decodes machine-specific Alarms (Cat 8 Grp 0, including PLC faults 1..499 & Stop Reasons 500..599),
    Stop Reason HMI Buttons (Cat 93 Grp 0), and Operator Messages (Cat 13 Grp 0) from Config/TYPECONF.CNF.
    """
    try:
        import struct
        import hashlib

        allrecords = _decode_cnf_records(typeconf_path, expected_len=290)
        if not allrecords:
            return False

        def _cstr(buf: bytes, start: int, length: int) -> str:
            chunk = buf[start:start + length].split(b"\x00")[0]
            return chunk.decode("latin1", errors="ignore").strip()

        group_labels = {
            1: "SYSTEM_ALARM",
            2: "CONTROLLER_ALARM",
            3: "PLC_ALARM",
            4: "STOP_REASON",
        }

        alarms: Dict[str, Dict[str, Any]] = {}
        stop_reasons: List[Dict[str, Any]] = []
        operator_messages: Dict[str, Dict[str, Any]] = {}

        for (cat, sub, idx), raw in sorted(allrecords.items()):
            if cat == 8 and sub == 0 and idx > 0:
                title_local = _cstr(raw, 6, 21)
                title_en = _cstr(raw, 27, 21)
                det_local_1 = _cstr(raw, 48, 31)
                det_local_2 = _cstr(raw, 79, 31)
                det_en_1 = _cstr(raw, 110, 31)
                det_en_2 = _cstr(raw, 141, 31)

                detail_local = " ".join(p for p in (det_local_1, det_local_2) if p).strip()
                detail_en = " ".join(p for p in (det_en_1, det_en_2) if p).strip()

                title = title_en or title_local
                if not title or title == "---":
                    continue

                alarm_class = int(raw[173])
                alarm_group = int(raw[175])
                action_code = int(raw[177])
                is_stop_reason = (alarm_group == 4) or (500 <= idx <= 599)
                category = "STOP_REASON" if is_stop_reason else group_labels.get(alarm_group, "PLC_ALARM")

                alarms[str(idx)] = {
                    "alarm_code": idx,
                    "title": title,
                    "detail": detail_en or detail_local,
                    "title_local": title_local,
                    "detail_local": detail_local,
                    "category": category,
                    "is_stop_reason": is_stop_reason,
                    "alarm_class": alarm_class,
                    "alarm_group": alarm_group,
                    "action_code": action_code,
                }
            elif cat == 93 and sub == 0 and idx > 0:
                label_local = _cstr(raw, 6, 21)
                label_display = _cstr(raw, 27, 21)
                btn_no = int(raw[48]) or idx
                enabled = int(raw[49])
                linked_alarm_id = int(struct.unpack_from("<H", raw, 50)[0])
                stop_reasons.append({
                    "button_no": btn_no,
                    "enabled": enabled,
                    "alarm_code": linked_alarm_id,
                    "label": label_display or label_local,
                    "label_local": label_local,
                })
            elif cat == 13 and sub == 0 and idx > 0:
                l1_loc = _cstr(raw, 6, 31)
                l2_loc = _cstr(raw, 37, 31)
                l1_en = _cstr(raw, 68, 31)
                l2_en = _cstr(raw, 99, 31)
                txt_local = " ".join(p for p in (l1_loc, l2_loc) if p).strip()
                txt_en = " ".join(p for p in (l1_en, l2_en) if p).strip()
                if txt_en or txt_local:
                    operator_messages[str(idx)] = {
                        "id": idx,
                        "text": txt_en or txt_local,
                        "text_local": txt_local,
                    }

        if not alarms and not stop_reasons and not operator_messages:
            return False

        stop_reasons.sort(key=lambda x: x["button_no"])

        with open(typeconf_path, "rb") as f_raw:
            cnf_sha = hashlib.sha256(f_raw.read()).hexdigest()

        export_data = {
            "source": os.path.basename(typeconf_path),
            "sha256": cnf_sha,
            "alarm_count": len(alarms),
            "stop_reason_count": sum(1 for a in alarms.values() if a.get("is_stop_reason")),
            "stop_reason_buttons": stop_reasons,
            "operator_messages": operator_messages,
            "alarms": alarms,
            "generated_at": datetime.now().isoformat(),
        }
        with open(output_json_path, "w", encoding="utf-8") as f:
            json.dump(export_data, f, indent=2, ensure_ascii=False)
        logger.info(
            f"Decoded TYPECONF alarms: {len(alarms)} alarms "
            f"({export_data['stop_reason_count']} stop reasons, {len(stop_reasons)} buttons, "
            f"{len(operator_messages)} operator messages)."
        )
        return True
    except Exception as e:
        logger.warning(f"Failed decoding TYPECONF alarms/stop reasons from {typeconf_path}: {e}")
        return False


_TYPECONF_CAT_NAMES: Dict[int, str] = {
    1: "Function Groups",
    2: "Parameter Definitions",
    3: "Functions",
    5: "Batch Parameters (Load/Length/Liquor)",
    6: "Batch Header Fields (Lot/Order/Customer)",
    8: "Alarms & Stop Reasons",
    9: "Valves & Digital Outputs",
    10: "Info Words (IW Telemetry)",
    11: "Consumption Counters",
    13: "Operator Messages / Call-Offs",
    16: "Controller Types",
    17: "PID / Controller Tuning Parameters",
    18: "Control Loops",
    19: "Machine Timers & Delays",
    20: "Machine Limits & Capacities",
    22: "Program Reference Label",
    23: "Water / Media Labels",
    24: "Batch Time Statistics",
    25: "Batch Event Counters",
    26: "Machine / Operator Info Labels",
    28: "Reference Label",
    29: "HMI Overview Screen",
    31: "System Limits (Max Batches/Alarms)",
    35: "Machine Type",
    37: "PLC Placement Header",
    38: "PLC I/O Board Types",
    41: "Main Tank Label",
    43: "Vendor Label",
    47: "Tank Level Definitions",
    50: "Process Signals / Modes",
    51: "Parameter Enum Choices",
    53: "Analog Input Channels",
    54: "Analog Output Channels",
    56: "Chart Title",
    60: "Mimic / Graphic Symbols",
    61: "Mimic Symbol Bitmaps",
    64: "History Label",
    69: "Speed / Drive Labels",
    70: "Process Stage / Tank Labels",
    72: "I/O Module Channel Definitions",
    73: "I/O Module Log Definitions",
    77: "Trend / Curve Axis Labels",
    78: "Machine Resources / Columns",
    79: "HMI Menu Actions",
    81: "HMI Screen Tabs",
    83: "Temperature/Time Chart Modes",
    89: "Tank Level Mimic Labels",
    90: "HMI Fonts",
    93: "Stop Reason HMI Buttons",
    97: "Controller Series",
}

_UNIT_CATS = {2, 5, 10, 11, 17, 19, 20, 24, 77}


def decode_typeconf_catalog_if_possible(typeconf_path: str, output_json_path: str) -> bool:
    """
    Decodes ALL valid categories (Cat 1..150) from Config/TYPECONF.CNF into a unified
    typeconf_catalog.json file in 02_CONFIG_SIAP_PAKAI/, containing both semantic sections
    (batch headers, valves, consumption counters, operator messages, controllers, timers,
    limits, mimic symbols, HMI screens, stop reasons) and the complete Cat_<c>_Grp_<g> map.
    """
    try:
        import struct
        import hashlib

        allrecords = _decode_cnf_records(typeconf_path, expected_len=290)
        if not allrecords:
            return False

        def _cstr(buf: bytes, start: int, length: int) -> str:
            chunk = buf[start:start + length].split(b"\x00")[0]
            s = chunk.decode("cp850", errors="ignore").strip()
            # Filter out pure non-printable/control garbage
            if s and sum(1 for ch in s if ord(ch) < 32) > 0:
                s = "".join(ch for ch in s if ord(ch) >= 32).strip()
            return s

        categories: Dict[str, List[Dict[str, Any]]] = {}
        category_summary: Dict[str, Dict[str, Any]] = {}

        for (cat, sub, idx), raw in sorted(allrecords.items()):
            if not (1 <= cat <= 150 and sub <= 50):
                continue
            # Skip corrupted/sentinel huge indices
            if idx > 5000:
                continue

            cat_key = f"Cat_{cat}_Grp_{sub}"
            entry: Optional[Dict[str, Any]] = None

            if cat == 8 and sub == 0:
                if idx <= 0:
                    continue
                t_loc = _cstr(raw, 6, 21)
                t_en = _cstr(raw, 27, 21)
                d_loc = " ".join(p for p in (_cstr(raw, 48, 31), _cstr(raw, 79, 31)) if p).strip()
                d_en = " ".join(p for p in (_cstr(raw, 110, 31), _cstr(raw, 141, 31)) if p).strip()
                name = t_en or t_loc
                if not name or name == "---":
                    continue
                alarm_group = int(raw[175])
                is_stop = (alarm_group == 4) or (500 <= idx <= 599)
                entry = {
                    "id": idx,
                    "name": name,
                    "name_local": t_loc,
                    "detail": d_en or d_loc,
                    "detail_local": d_loc,
                    "alarm_class": int(raw[173]),
                    "alarm_group": alarm_group,
                    "action_code": int(raw[177]),
                    "is_stop_reason": is_stop,
                }
            elif cat == 93 and sub == 0:
                if idx <= 0:
                    continue
                l_loc = _cstr(raw, 6, 21)
                l_en = _cstr(raw, 27, 21)
                entry = {
                    "id": idx,
                    "button_no": int(raw[48]) or idx,
                    "enabled": int(raw[49]),
                    "alarm_code": int(struct.unpack_from("<H", raw, 50)[0]),
                    "name": l_en or l_loc,
                    "name_local": l_loc,
                }
            elif cat == 13 and sub == 0:
                if idx <= 0:
                    continue
                t_loc = " ".join(p for p in (_cstr(raw, 6, 31), _cstr(raw, 37, 31)) if p).strip()
                t_en = " ".join(p for p in (_cstr(raw, 68, 31), _cstr(raw, 99, 31)) if p).strip()
                if not (t_en or t_loc):
                    continue
                entry = {
                    "id": idx,
                    "name": t_en or t_loc,
                    "name_local": t_loc,
                }
            elif cat == 61:
                sym = _cstr(raw, 6, 16)
                if not sym:
                    continue
                entry = {"id": idx, "symbol": sym}
            else:
                n_loc = _cstr(raw, 6, 21)
                n_en = _cstr(raw, 27, 21)
                name = n_en or n_loc
                if not name:
                    continue
                entry = {
                    "id": idx,
                    "name": name,
                    "name_local": n_loc,
                }
                if cat in _UNIT_CATS:
                    u_loc = _cstr(raw, 48, 11)
                    u_en = _cstr(raw, 59, 11)
                    unit = u_en or u_loc
                    if unit:
                        entry["unit"] = unit
                        if u_loc and u_loc != unit:
                            entry["unit_local"] = u_loc

            if entry is not None:
                categories.setdefault(cat_key, []).append(entry)

        if not categories:
            return False

        for cat_key, rows in categories.items():
            parts = cat_key.split("_")
            c_num = int(parts[1])
            g_num = int(parts[3])
            category_summary[cat_key] = {
                "cat": c_num,
                "grp": g_num,
                "description": _TYPECONF_CAT_NAMES.get(c_num, f"Category {c_num}"),
                "count": len(rows),
            }

        def _by_cat(c_num: int) -> Any:
            matched = {k: v for k, v in categories.items() if k.startswith(f"Cat_{c_num}_")}
            if len(matched) == 1 and f"Cat_{c_num}_Grp_0" in matched:
                return matched[f"Cat_{c_num}_Grp_0"]
            return matched

        sections = {
            "function_groups": _by_cat(1),
            "batch_parameters": _by_cat(5),
            "batch_headers": _by_cat(6),
            "valves_actuators": _by_cat(9),
            "consumption_counters": _by_cat(11),
            "operator_messages": _by_cat(13),
            "controller_types": _by_cat(16),
            "controller_tuning_params": _by_cat(17),
            "control_loops": _by_cat(18),
            "machine_timers": _by_cat(19),
            "machine_limits": _by_cat(20),
            "batch_time_statistics": _by_cat(24),
            "batch_event_counters": _by_cat(25),
            "system_limits": _by_cat(31),
            "plc_io_boards": _by_cat(38),
            "process_signals": _by_cat(50),
            "parameter_choices": _by_cat(51),
            "mimic_symbols": _by_cat(60),
            "mimic_bitmaps": _by_cat(61),
            "hmi_stages": _by_cat(70),
            "io_module_channels": _by_cat(72),
            "io_module_logs": _by_cat(73),
            "trend_axes": _by_cat(77),
            "hmi_menu_actions": _by_cat(79),
            "hmi_screen_tabs": _by_cat(81),
            "stop_reason_buttons": _by_cat(93),
        }

        with open(typeconf_path, "rb") as f_raw:
            cnf_sha = hashlib.sha256(f_raw.read()).hexdigest()

        export_data = {
            "source": os.path.basename(typeconf_path),
            "sha256": cnf_sha,
            "total_categories": len(categories),
            "total_records": sum(len(v) for v in categories.values()),
            "category_summary": category_summary,
            "sections": sections,
            "categories": categories,
            "generated_at": datetime.now().isoformat(),
        }
        with open(output_json_path, "w", encoding="utf-8") as f:
            json.dump(export_data, f, indent=2, ensure_ascii=False)
        logger.info(
            f"Decoded full TYPECONF catalog: {len(categories)} categories, "
            f"{export_data['total_records']} records -> {os.path.basename(output_json_path)}."
        )
        return True
    except Exception as e:
        logger.warning(f"Failed decoding full TYPECONF catalog from {typeconf_path}: {e}")
        return False


def decode_userconf_if_possible(userconf_path: str, output_json_path: str) -> bool:
    """
    Decodes Config/USERCONF.CNF to extract custom main process labels (Label 1..20)
    and additional/Nachsatz process labels (NETRAL ULANG, SOAPING, FIXING, etc.).
    """
    try:
        import hashlib
        analisis_dir = os.path.join(DA_TEX_ROOT, "program", "Analisis")
        if analisis_dir not in sys.path:
            sys.path.append(analisis_dir)
        from cnf_decode import txt as decode_txt

        allrecords = _decode_cnf_records(userconf_path, expected_len=290)
        if not allrecords:
            return False

        main_labels: Dict[str, Dict[str, Any]] = {}
        nachsatz_labels: Dict[str, Dict[str, Any]] = {}

        for (cat, sub, idx), raw in sorted(allrecords.items()):
            if cat != 4:
                continue
            name_local = decode_txt(raw[6:27])
            name_en = decode_txt(raw[27:48]) or name_local
            entry = {
                "id": idx,
                "name_local": name_local,
                "name": name_en
            }
            if sub == 0:
                main_labels[str(idx)] = entry
            elif sub == 1:
                nachsatz_labels[str(idx)] = entry

        with open(userconf_path, "rb") as f_raw:
            sha = hashlib.sha256(f_raw.read()).hexdigest()

        export_data = {
            "source": os.path.basename(userconf_path),
            "sha256": sha,
            "main_labels": main_labels,
            "nachsatz_labels": nachsatz_labels,
            "generated_at": datetime.now().isoformat()
        }
        with open(output_json_path, "w", encoding="utf-8") as f:
            json.dump(export_data, f, indent=2, ensure_ascii=False)
        logger.info(f"Decoded USERCONF.CNF: {len(main_labels)} main labels, {len(nachsatz_labels)} nachsatz labels.")
        return True
    except Exception as e:
        logger.warning(f"USERCONF.CNF decoding failed: {e}")
        return False


def _tc_record_label(raw: Optional[bytes]) -> str:
    """Extracts human-readable label (English preferred, fallback local) from a 290-byte TYPECONF record."""
    if not raw or len(raw) < 48:
        return ""
    en = raw[27:48].split(b"\0", 1)[0].decode("cp437", errors="replace").strip()
    lo = raw[6:27].split(b"\0", 1)[0].decode("cp437", errors="replace").strip()
    return en or lo


def decode_machconf_if_possible(
    machconf_path: str,
    output_json_path: str,
    typeconf_path: Optional[str] = None
) -> bool:
    """
    Decodes Config/MACHCONF.CNF full machine parameters, timers, system settings,
    sensor/PID calibration, tank volume calibration curves, I/O boards, and identity strings.
    Cross-references TYPECONF.CNF (when available) for exact parameter labels.
    """
    try:
        import re
        import math
        import struct
        import hashlib

        allrecords = _decode_cnf_records(machconf_path, expected_len=None)
        with open(machconf_path, "rb") as f_raw:
            raw_bytes = f_raw.read()
        sha = hashlib.sha256(raw_bytes).hexdigest()

        # Load TYPECONF.CNF for label cross-referencing if available
        if not typeconf_path:
            candidate_tc = os.path.join(os.path.dirname(machconf_path), "TYPECONF.CNF")
            if os.path.isfile(candidate_tc):
                typeconf_path = candidate_tc
        tc_records: Dict[tuple, bytes] = {}
        if typeconf_path and os.path.isfile(typeconf_path):
            try:
                tc_records = _decode_cnf_records(typeconf_path, expected_len=290)
            except Exception:
                tc_records = {}

        def _read_float_table(rec_bytes: bytes, cat_id: int, max_idx: int = 120) -> Dict[str, Dict[str, Any]]:
            payload = rec_bytes[6:]
            out: Dict[str, Dict[str, Any]] = {}
            max_slots = min(max_idx, len(payload) // 4)
            for i in range(1, max_slots + 1):
                t_rec = tc_records.get((cat_id, 0, i))
                if not t_rec:
                    continue
                val = struct.unpack_from("<f", payload, (i - 1) * 4)[0]
                if not math.isfinite(val):
                    continue
                rounded = int(val) if float(val).is_integer() else round(float(val), 4)
                out[str(i)] = {
                    "id": i,
                    "name": _tc_record_label(t_rec),
                    "value": rounded
                }
            return out

        machine_params = _read_float_table(allrecords[(20, 0, 1)], 20, 100) if (20, 0, 1) in allrecords else {}
        machine_timers = _read_float_table(allrecords[(19, 0, 1)], 19, 100) if (19, 0, 1) in allrecords else {}
        system_params = _read_float_table(allrecords[(31, 0, 1)], 31, 120) if (31, 0, 1) in allrecords else {}

        # Cat 18: Controllers & sensor calibration
        controllers: Dict[str, Dict[str, Any]] = {}
        for k in sorted(allrecords.keys()):
            if k[0] != 18:
                continue
            payload = allrecords[k][6:]
            vals = []
            for j in range(min(16, len(payload) // 4)):
                v = struct.unpack_from("<f", payload, j * 4)[0]
                vals.append(round(float(v), 4) if math.isfinite(v) else 0.0)
            # Trim trailing zeros while keeping at least 4 entries
            while len(vals) > 4 and vals[-1] == 0.0:
                vals.pop()
            controllers[f"{k[1]}_{k[2]}"] = {
                "key": list(k),
                "name": _tc_record_label(tc_records.get(k)) or f"Controller {k[1]}/{k[2]}",
                "values": vals
            }

        # Cat 75: Level/Volume Calibration Curves (Niveaumat)
        level_curves: Dict[str, Dict[str, Any]] = {}
        for k in sorted(allrecords.keys()):
            if k[0] != 75:
                continue
            payload = allrecords[k][6:]
            points = []
            for j in range(min(30, len(payload) // 8)):
                vol = struct.unpack_from("<f", payload, j * 8)[0]
                adc = struct.unpack_from("<f", payload, j * 8 + 4)[0]
                if not (math.isfinite(vol) and math.isfinite(adc)):
                    continue
                if vol == 0.0 and adc == 0.0 and j > 0:
                    break
                points.append({
                    "volume_l": round(float(vol), 2),
                    "raw_adc": round(float(adc), 2)
                })
            niv_name = _tc_record_label(tc_records.get((18, k[1], k[2]))) or f"Niveaumat {k[2]}"
            level_curves[str(k[2])] = {
                "key": list(k),
                "name": niv_name,
                "points_count": len(points),
                "points": points
            }

        # Cat 39: I/O Hardware Boards
        io_boards: List[Dict[str, Any]] = []
        for k in sorted(allrecords.keys()):
            if k[0] != 39:
                continue
            b_name = _tc_record_label(tc_records.get(k))
            nz_bytes = sum(1 for b in allrecords[k][6:] if b != 0)
            if b_name or nz_bytes > 0:
                io_boards.append({
                    "slot": k[2],
                    "name": b_name or f"Slot {k[2]}",
                    "active": nz_bytes > 0,
                    "config_bytes_nonzero": nz_bytes
                })

        # Cat 35 & general printable metadata strings
        info_strings: List[str] = []
        identity_strings: List[str] = []
        if (35, 0, 1) in allrecords:
            for m in re.findall(rb"[\x20-\x7e]{2,50}", allrecords[(35, 0, 1)][6:]):
                s = m.decode("cp1252", errors="ignore").strip()
                if s and s not in identity_strings:
                    identity_strings.append(s)
        for (_, _, _), rec in sorted(allrecords.items()):
            for m in re.findall(rb"[\x20-\x7e]{4,40}", rec):
                s = m.decode("cp1252", errors="ignore").strip()
                if s and s not in info_strings and any(c.isalpha() for c in s):
                    info_strings.append(s)
                    if len(info_strings) >= 25:
                        break
            if len(info_strings) >= 25:
                break

        # Build normalized lookup by lowercase parameter name for summary extraction
        p_by_name = {
            v["name"].lower().strip(): v["value"]
            for v in machine_params.values()
            if v.get("name")
        }

        def _find_param(*patterns: str) -> Optional[float]:
            for pat in patterns:
                pl = pat.lower()
                if pl in p_by_name:
                    return p_by_name[pl]
            for pat in patterns:
                pl = pat.lower()
                for k_name, val in p_by_name.items():
                    if pl in k_name:
                        return val
            return None

        # Extract controller machine ID & label from Cat 35 strings
        ctrl_machine_id = None
        ctrl_label = None
        timezone_str = None
        ot_paths = [s for s in identity_strings if s.startswith("\\OT\\")]
        for s in identity_strings:
            if not ctrl_label and "SECOM" in s.upper() and any(ch.isdigit() for ch in s):
                ctrl_label = s
            if not timezone_str and "TIME" in s.upper() and " " in s:
                timezone_str = s
        if "DEFAULT" in identity_strings:
            idx_def = identity_strings.index("DEFAULT")
            if idx_def + 1 < len(identity_strings):
                cand = identity_strings[idx_def + 1]
                if len(cand) <= 12 and not cand.startswith("\\"):
                    ctrl_machine_id = cand

        amount_add = _find_param("amount add")
        has_stock_val = _find_param("have stock tank")
        has_stock_tank = bool(has_stock_val) if has_stock_val is not None else (_find_param("max.fill.quant. st1") or 0) > 0
        add_count = int(amount_add) if amount_add is not None else (
            (1 if _find_param("max.fill.quant. dt1") else 0) + (1 if _find_param("max.fill.quant. dt2") else 0)
        )
        tanks_total = add_count + (1 if has_stock_tank else 0)

        summary = {
            "controller_machine_id": ctrl_machine_id,
            "controller_label": ctrl_label,
            "timezone": timezone_str,
            "orgatex_paths": ot_paths,
            "min_load_kg": _find_param("min. load"),
            "capacity_kg": _find_param("max. load"),
            "min_fill_l": _find_param("min. fill quantity"),
            "max_fill_l": _find_param("max. fill quantity"),
            "min_liquor_ratio": _find_param("min. liquor ratio"),
            "max_liquor_ratio": _find_param("max. liquor ratio"),
            "winch_min_speed": _find_param("winch min. speed"),
            "winch_max_speed": _find_param("winch max. speed"),
            "max_diff_pressure_bar": _find_param("max. diff. pressure"),
            "max_temp_c": _find_param("max. temperature"),
            "depressure_temp_c": _find_param("depressure temp."),
            "ht_enable_temp_c": _find_param("limit temp. ht enab."),
            "pressurize_temp_c": _find_param("temperat. pressurize"),
            "seam_quantity": _find_param("seam quantity"),
            "addition_tanks_count": add_count if add_count > 0 else None,
            "has_stock_tank": has_stock_tank,
            "tanks_count": tanks_total if tanks_total > 0 else None,
            "tanks": {
                "main_tank": {
                    "min_fill_l": _find_param("min. fill quantity"),
                    "max_fill_l": _find_param("max. fill quantity"),
                    "batch_fill_level_l": _find_param("batch fill level"),
                    "filling_valves": _find_param("max. filling valves"),
                    "draining_types": _find_param("max. draining types"),
                    "level_min_pct": _find_param("level min, mt"),
                    "level_mid_pct": _find_param("level mid, mt"),
                    "level_rinse_pct": _find_param("level rins, mt"),
                    "level_max_pct": _find_param("level max, mt"),
                    "power_drain_level_pct": _find_param("powerdrn lev, mt"),
                },
                "dt1": {
                    "max_fill_l": _find_param("max.fill.quant. dt1"),
                    "max_temp_c": _find_param("max temperature dt1"),
                    "filling_valves": _find_param("filling valves dt1"),
                    "stirrer_level_pct": _find_param("stirrer level dt1"),
                    "level_min_pct": _find_param("level min, dt1"),
                    "level_mid_pct": _find_param("level middle, dt1"),
                    "level_max_pct": _find_param("level max, dt1"),
                },
                "dt2": {
                    "max_fill_l": _find_param("max.fill.quant. dt2"),
                    "max_temp_c": _find_param("max temperature dt2"),
                    "filling_valves": _find_param("filling valves dt2"),
                    "stirrer_level_pct": _find_param("stirrer level dt2"),
                    "level_min_pct": _find_param("level min, dt2"),
                    "level_mid_pct": _find_param("level middle, dt2"),
                    "level_max_pct": _find_param("level max, dt2"),
                },
                "stock_tank": {
                    "enabled": has_stock_tank,
                    "max_fill_l": _find_param("max.fill.quant. st1"),
                    "max_temp_c": _find_param("max. temp. st"),
                    "filling_valves": _find_param("filling valves st"),
                    "level_min_pct": _find_param("level min, st1"),
                    "level_mid_pct": _find_param("level middle, st1"),
                    "level_max_pct": _find_param("level max, st1"),
                }
            }
        }
        # Clean None values from top-level summary
        summary = {k: v for k, v in summary.items() if v is not None}

        export_data = {
            "source": os.path.basename(machconf_path),
            "sha256": sha,
            "size_bytes": len(raw_bytes),
            "record_count": len(allrecords),
            "summary": summary,
            "machine_parameters": machine_params,
            "machine_timers": machine_timers,
            "system_parameters": system_params,
            "controllers_calibration": controllers,
            "level_calibration_curves": level_curves,
            "io_boards": io_boards,
            "identity_strings": identity_strings,
            "metadata_strings": info_strings,
            "generated_at": datetime.now().isoformat()
        }
        with open(output_json_path, "w", encoding="utf-8") as f:
            json.dump(export_data, f, indent=2, ensure_ascii=False)
        return True
    except Exception as e:
        logger.warning(f"MACHCONF.CNF decoding failed: {e}")
        return False


def sync_machine_ready_config(machine_no: str, ip_address: Optional[str] = None):
    """
    Synchronizes downloaded HMI config files (.CNF) to 02_CONFIG_SIAP_PAKAI/.
    Strictly separates SECOM configuration files from .AWL PLC execution binaries:
      - Config/TYPECONF.CNF -> typeconf_functions.json (Function IDs, parameters, limits, slots, choices)
      - Config/CONFTEXT.CNF & FNLEGEND.CNF -> text & alarm metadata
      - Config/USERCONF.CNF -> userconf_labels.json (Label 1-20 & Nachsatz process labels)
      - Config/MACHCONF.CNF -> machconf_info.json (machine-specific settings)
      - Config/*.AWL -> PLC execution logic metadata only (NEVER used as Function ID source)
    """
    folder_name = normalize_folder_name(machine_no)
    m_dir = os.path.join(WORKSPACE_BASE, folder_name)
    raw_dir = os.path.join(m_dir, "01_CONFIG_DARI_HMI")
    dec_dir = os.path.join(m_dir, "02_CONFIG_SIAP_PAKAI")
    ref_prg_dir = os.path.join(m_dir, "03_CONTOH_PRG_DARI_HMI")
    os.makedirs(dec_dir, exist_ok=True)
    prof_file = os.path.join(dec_dir, "machine_profile.json")

    tc_file = os.path.join(raw_dir, "TYPECONF.CNF")
    ct_file = os.path.join(raw_dir, "CONFTEXT.CNF")
    fn_file = os.path.join(raw_dir, "FNLEGEND.CNF")
    uc_file = os.path.join(raw_dir, "USERCONF.CNF")
    mc_file = os.path.join(raw_dir, "MACHCONF.CNF")

    has_tc = os.path.exists(tc_file)
    has_ct = os.path.exists(ct_file)
    has_fn = os.path.exists(fn_file)
    has_uc = os.path.exists(uc_file)
    has_mc = os.path.exists(mc_file)

    target_func = os.path.join(dec_dir, "typeconf_functions.json")
    target_alarms = os.path.join(dec_dir, "typeconf_alarms.json")
    target_catalog = os.path.join(dec_dir, "typeconf_catalog.json")
    target_conf = os.path.join(dec_dir, "conftext_aligned.json")
    target_userconf = os.path.join(dec_dir, "userconf_labels.json")
    target_machconf = os.path.join(dec_dir, "machconf_info.json")

    # 1. Functions, Parameters, Alarms, Stop Reasons & Full Category Catalog strictly from TYPECONF.CNF
    if has_tc:
        decode_typeconf_if_possible(tc_file, target_func, sample_prg_dir=ref_prg_dir)
        decode_typeconf_alarms_if_possible(tc_file, target_alarms)
        decode_typeconf_catalog_if_possible(tc_file, target_catalog)
    elif not os.path.exists(target_func) and os.path.exists(BASELINE_FUNCTIONS):
        shutil.copy2(BASELINE_FUNCTIONS, target_func)

    # 2. Texts & Alarms dictionary (CONFTEXT.CNF / FNLEGEND.CNF)
    if not os.path.exists(target_conf) and os.path.exists(BASELINE_CONFTEXT):
        shutil.copy2(BASELINE_CONFTEXT, target_conf)

    # 3. Custom Program / Process Labels from USERCONF.CNF
    if has_uc:
        decode_userconf_if_possible(uc_file, target_userconf)

    # 4. Machine Parameters from MACHCONF.CNF
    machconf_summary: Dict[str, Any] = {}
    if has_mc:
        if decode_machconf_if_possible(mc_file, target_machconf, typeconf_path=tc_file if has_tc else None):
            try:
                with open(target_machconf, "r", encoding="utf-8") as f_mc:
                    machconf_summary = json.load(f_mc).get("summary", {})
            except Exception:
                machconf_summary = {}

    # Machine profile JSON
    prof_data = {}
    if os.path.exists(prof_file):
        try:
            with open(prof_file, "r", encoding="utf-8") as f:
                prof_data = json.load(f)
        except Exception:
            pass

    raw_files = os.listdir(raw_dir) if os.path.exists(raw_dir) else []
    awl_files = [f for f in raw_files if f.upper().endswith(".AWL")]

    # Promote key physical specs from MACHCONF.CNF into machine_profile.json
    if machconf_summary:
        for field in (
            "controller_machine_id",
            "controller_label",
            "timezone",
            "min_load_kg",
            "capacity_kg",
            "min_fill_l",
            "max_fill_l",
            "min_liquor_ratio",
            "max_liquor_ratio",
            "winch_min_speed",
            "winch_max_speed",
            "max_diff_pressure_bar",
            "max_temp_c",
            "depressure_temp_c",
            "ht_enable_temp_c",
            "pressurize_temp_c",
            "seam_quantity",
            "addition_tanks_count",
            "has_stock_tank",
            "tanks_count",
            "tanks",
        ):
            if field in machconf_summary and machconf_summary[field] is not None:
                prof_data[field] = machconf_summary[field]

    prof_data.update({
        "machine_no": machine_no.upper(),
        "folder_name": folder_name,
        "ip_address": ip_address or prof_data.get("ip_address", ""),
        "has_custom_hmi_config": (has_tc and has_ct),
        "has_typeconf": has_tc,
        "has_conftext": has_ct,
        "has_fnlegend": has_fn,
        "has_userconf": has_uc,
        "has_machconf": has_mc,
        "has_awl_plc_program": len(awl_files) > 0,
        "awl_files": awl_files,
        "config_sources": {
            "program_recipes": "PROGRAMS/*.PRG",
            "function_definitions": "Config/TYPECONF.CNF" if has_tc else "baseline_typeconf",
            "function_texts_alarms": [f for f, ok in [("Config/CONFTEXT.CNF", has_ct), ("Config/FNLEGEND.CNF", has_fn)] if ok],
            "custom_process_labels": "Config/USERCONF.CNF" if has_uc else None,
            "machine_parameters": "Config/MACHCONF.CNF" if has_mc else None,
            "plc_execution_logic_only": [f"Config/{f}" for f in awl_files]
        },
        "status": "ready" if (has_tc and has_ct) else "baseline_ready",
        "last_synced_at": datetime.now().isoformat(),
        "files_in_hmi_dir": raw_files
    })

    with open(prof_file, "w", encoding="utf-8") as f:
        json.dump(prof_data, f, indent=2)

def fetch_machine_config_from_hmi(
    ip: str,
    machine_no: str,
    ftp_port: int = 21,
    remote_dir: Optional[str] = None,
    timeout: float = 4.0
) -> Dict[str, Any]:
    """
    Connects to SETEX HMI via FTP and downloads TYPECONF.CNF, CONFTEXT.CNF, MACHCONF.CNF,
    as well as all PLC program statement list files (.AWL).
    Saves them to WORKSPACE_PROGRAM_MESIN/<NAMA_MESIN>/01_CONFIG_DARI_HMI/
    and runs synchronization to 02_CONFIG_SIAP_PAKAI/.
    """
    folder_name = normalize_folder_name(machine_no)
    m_dir = ensure_machine_workspace(machine_no)
    raw_dir = os.path.join(m_dir, "01_CONFIG_DARI_HMI")

    logger.info(f"Starting auto-fetch config & AWL for {machine_no} ({folder_name}) at {ip}:{ftp_port}")

    downloaded = []
    failed = []
    resolved_remote_dir = None

    # Step 1: Probe and Connect FTP
    ftp = None
    try:
        ftp = ftplib.FTP(timeout=timeout)
        ftp.connect(ip, ftp_port)

        # Try anonymous first, then standard SETEX factory credentials
        logged_in = False
        login_attempts = [
            ("", ""),
            ("anonymous", ""),
            ("setex", "setex"),
            ("SETEX", "SETEX"),
            ("admin", "admin")
        ]
        last_auth_err = None
        for u, p in login_attempts:
            try:
                if u:
                    ftp.login(u, p)
                else:
                    ftp.login()
                logged_in = True
                break
            except Exception as auth_err:
                last_auth_err = auth_err
                continue

        if not logged_in:
            raise PermissionError(f"Login FTP gagal di {ip}: {last_auth_err}")

        ftp.voidcmd("TYPE I")  # Binary mode

        # Step 2: Auto-detect remote directory where .CNF & .AWL files reside
        check_dirs = list(CANDIDATE_CONFIG_DIRS)
        if remote_dir:
            normalized_remote = remote_dir.rstrip("/")
            if normalized_remote and normalized_remote not in check_dirs:
                check_dirs.insert(0, normalized_remote)

        remote_files_map = {}
        for cand_dir in check_dirs:
            try:
                nlst = ftp.nlst(cand_dir)
                cand_map = {}
                for item in nlst:
                    base_name = os.path.basename(item.replace("\\", "/"))
                    cand_map[base_name.upper()] = base_name
                
                # Check if TYPECONF.CNF, CONFTEXT.CNF, or any .CNF/.AWL is in this candidate folder
                has_target = any(target in cand_map for target in TARGET_CONFIG_FILES)
                has_awl_or_cnf = any(f.endswith(".AWL") or f.endswith(".CNF") for f in cand_map)
                if has_target or has_awl_or_cnf:
                    resolved_remote_dir = cand_dir
                    remote_files_map = cand_map
                    break
            except Exception:
                continue

        if not resolved_remote_dir:
            try:
                cur_nlst = ftp.nlst()
                cand_map = {os.path.basename(i.replace("\\", "/")).upper(): os.path.basename(i.replace("\\", "/")) for i in cur_nlst}
                if any(target in cand_map for target in TARGET_CONFIG_FILES) or any(f.endswith(".AWL") or f.endswith(".CNF") for f in cand_map):
                    resolved_remote_dir = "/"
                    remote_files_map = cand_map
            except Exception:
                pass

        if not resolved_remote_dir or not remote_files_map:
            raise FileNotFoundError(
                f"Tidak ditemukan folder konfigurasi HMI yang berisi file .CNF / .AWL pada kontroler {ip}. "
                f"Direktori yang dicek: {', '.join(check_dirs)}"
            )

        # Step 3: Change directory to resolved_remote_dir and download .CNF and .AWL files
        try:
            ftp.cwd(resolved_remote_dir)
        except Exception:
            pass

        # Identify all files to download: Standard TARGET_CONFIG_FILES + all *.CNF + all *.AWL
        download_targets = set(TARGET_CONFIG_FILES)
        for fname_upper in remote_files_map:
            if fname_upper.endswith(".CNF") or fname_upper.endswith(".AWL"):
                download_targets.add(fname_upper)

        # Sort so primary CNFs come first, then AWLs
        sorted_targets = sorted(
            download_targets,
            key=lambda x: (0 if x in TARGET_CONFIG_FILES else (1 if x.endswith(".AWL") else 2), x)
        )

        for target in sorted_targets:
            if target in remote_files_map:
                filename = remote_files_map[target]
                local_file = os.path.join(raw_dir, filename)
                try:
                    with open(local_file, "wb") as f_out:
                        ftp.retrbinary(f"RETR {filename}", f_out.write)
                    size = os.path.getsize(local_file)
                    file_category = "AWL" if target.endswith(".AWL") else "CNF"
                    downloaded.append({
                        "filename": filename,
                        "type": file_category,
                        "size_bytes": size,
                        "remote_path": f"{resolved_remote_dir}/{filename}"
                    })
                    logger.info(f"Downloaded {file_category} {filename} ({size} bytes) from {resolved_remote_dir}/{filename}")
                except Exception as dl_err:
                    failed.append({"filename": filename, "error": str(dl_err)})
                    logger.warning(f"Failed to download {filename}: {dl_err}")

    except (socket.timeout, TimeoutError):
        msg = f"Koneksi timeout ke HMI di {ip}:{ftp_port}. Kontroler offline atau tidak merespon dalam {timeout}s."
        logger.warning(msg)
        sync_machine_ready_config(machine_no, ip)
        return {
            "success": False,
            "machine_no": machine_no,
            "folder_name": folder_name,
            "ip_address": ip,
            "error_type": "TIMEOUT",
            "message": msg,
            "downloaded": [],
            "status": "baseline_active"
        }
    except Exception as e:
        msg = f"Gagal mengambil file config via FTP dari {ip}: {str(e)}"
        logger.warning(msg)
        sync_machine_ready_config(machine_no, ip)
        return {
            "success": False,
            "machine_no": machine_no,
            "folder_name": folder_name,
            "ip_address": ip,
            "error_type": "FTP_ERROR",
            "message": msg,
            "downloaded": [],
            "status": "baseline_active"
        }
    finally:
        if ftp:
            try:
                try:
                    ftp.quit()
                except Exception:
                    try:
                        ftp.close()
                    except Exception:
                        pass
            except Exception:
                pass

    # Step 4: Run auto-sync and decoding
    sync_machine_ready_config(machine_no, ip)

    success = len(downloaded) > 0
    return {
        "success": success,
        "machine_no": machine_no,
        "folder_name": folder_name,
        "ip_address": ip,
        "remote_dir": resolved_remote_dir,
        "downloaded": downloaded,
        "downloaded_count": len(downloaded),
        "failed": failed,
        "local_raw_path": raw_dir,
        "status": "ready" if success else "baseline_active",
        "message": (
            f"Berhasil mengunduh {len(downloaded)} file konfigurasi HMI dari {ip}." 
            if success else 
            f"Koneksi berhasil tetapi file .CNF tidak ditemukan di {ip}."
        )
    }

def get_machine_config_summary(machine_no: str) -> Dict[str, Any]:
    """Returns local configuration status for a given machine."""
    folder_name = normalize_folder_name(machine_no)
    m_dir = os.path.join(WORKSPACE_BASE, folder_name)
    raw_dir = os.path.join(m_dir, "01_CONFIG_DARI_HMI")
    dec_dir = os.path.join(m_dir, "02_CONFIG_SIAP_PAKAI")

    exists = os.path.isdir(m_dir)
    has_tc = os.path.exists(os.path.join(raw_dir, "TYPECONF.CNF")) if exists else False
    has_ct = os.path.exists(os.path.join(raw_dir, "CONFTEXT.CNF")) if exists else False
    has_mc = os.path.exists(os.path.join(raw_dir, "MACHCONF.CNF")) if exists else False

    has_dec_f = os.path.exists(os.path.join(dec_dir, "typeconf_functions.json")) if exists else False
    has_dec_t = os.path.exists(os.path.join(dec_dir, "conftext_aligned.json")) if exists else False

    status = "READY" if (has_tc and has_ct and has_dec_f) else ("BASELINE" if has_dec_f else "NOT_CONFIGURED")

    return {
        "machine_no": machine_no.upper(),
        "folder_name": folder_name,
        "workspace_exists": exists,
        "has_typeconf": has_tc,
        "has_conftext": has_ct,
        "has_machconf": has_mc,
        "has_decoded_functions": has_dec_f,
        "has_decoded_texts": has_dec_t,
        "config_status": status,
        "has_custom_hmi_config": (has_tc and has_ct)
    }

CANDIDATE_PROGRAM_DIRS = [
    # SECOM 777 default storage paths
    "/Storage/sc777ce/Programs",
    "/Storage/SC777CE/Programs",
    "/storage/sc777ce/programs",
    "\\Storage\\SC777CE\\Programs",
    "\\storage\\sc777ce\\Programs",
    "/Storage/SC777CE/PROGRAMS",
    "/storage/SC777CF/Programs",
    "/Storage/SC777CF/Programs",
    "/sc777ce/Programs",
    "/SC777CF/Programs",
    # SECOM 797 default flashdisk paths
    "/Flashdisk/SC797CE/Programs",
    "/Flashdisk/sc797ce/Programs",
    "/flashdisk/sc797ce/programs",
    "/flashdisk/SC797CE/programs",
    "\\Flashdisk\\SC797CE\\Programs",
    "\\flashdisk\\sc797ce\\programs",
    "/Flashdisk/SC797CE/PROGRAMS",
    "/Flashdisk/sc797ce/PROGRAMS",
    "/sc797ce/Programs",
    "/Storage/SC797CE/Programs",
    "\\Storage\\SC797CE\\Programs",
    # SECOM 757 / 737 (e.g. DONPRO)
    "/Storage/SC757CE/Programs",
    "/Storage/sc757ce/Programs",
    "/Flashdisk/SC757CE/Programs",
    "/Flashdisk/sc757ce/Programs",
    "/Storage/SC737CE/Programs",
    "/Storage/sc737ce/Programs",
    "/Flashdisk/SC737CE/Programs",
    "/Flashdisk/sc737ce/Programs",
    # Generic root programs
    "/Programs",
    "/PROGRAMS",
    "."
]

def fetch_machine_programs_from_hmi(
    machine_no: str,
    ip: str,
    ftp_port: int = 21,
    timeout: float = 10.0,
    remote_dir: Optional[str] = None
) -> Dict[str, Any]:
    """
    Connects to SETEX HMI controller via FTP (Port 21), locates the remote Programs folder,
    downloads all .PRG binary files into WORKSPACE_PROGRAM_MESIN/<NAMA_MESIN>/03_CONTOH_PRG_DARI_HMI/,
    parses each program, and registers it into OpenOrgaTEX programs database.
    Optimized for Windows CE (SETEX SECOM 777/737).
    """
    folder_name = normalize_folder_name(machine_no)
    clean_no = machine_no.strip().upper().replace("MESIN_", "")
    m_dir = ensure_machine_workspace(machine_no)
    ref_dir = os.path.join(m_dir, "03_CONTOH_PRG_DARI_HMI")
    out_dir = os.path.join(m_dir, "04_HASIL_PROGRAM_CELUP")
    os.makedirs(ref_dir, exist_ok=True)
    os.makedirs(out_dir, exist_ok=True)

    meta_path = os.path.join(BACKEND_DATA_DIR, "programs_custom.json")
    compiled_dir = os.path.join(BACKEND_DATA_DIR, "compiled_prg")
    os.makedirs(compiled_dir, exist_ok=True)

    downloaded = []
    failed = []
    parsed_programs = []
    resolved_remote_dir = None
    ftp_connected = False
    ftp_error_msg = None

    # Step 1: Attempt FTP download from HMI controller
    if ip:
        ftp = None
        try:
            ftp = ftplib.FTP(timeout=timeout)
            ftp.connect(ip, ftp_port)
            login_attempts = [
                ("", ""),
                ("anonymous", ""),
                ("setex", "setex"),
                ("SETEX", "SETEX"),
                ("admin", "admin")
            ]
            logged_in = False
            for u, p in login_attempts:
                try:
                    if u:
                        ftp.login(u, p)
                    else:
                        ftp.login()
                    logged_in = True
                    break
                except Exception:
                    continue

            if logged_in:
                ftp_connected = True
                try:
                    ftp.set_pasv(True)
                except Exception:
                    pass
                ftp.voidcmd("TYPE I")  # Binary mode

                # Target dirs to try: prioritize requested remote_dir, then smart fallback
                dirs_to_try = []
                if remote_dir:
                    clean_r = remote_dir.strip().rstrip("/\\")
                    dirs_to_try.append(clean_r)
                    dirs_to_try.append(clean_r.replace("/", "\\"))
                    dirs_to_try.append(clean_r.replace("\\", "/"))
                    if "SC777" in clean_r.upper():
                        # Automatic fallback to SECOM 797 Flashdisk
                        dirs_to_try.extend([
                            "/Flashdisk/SC797CE/Programs",
                            "/flashdisk/sc797ce/programs",
                            "\\Flashdisk\\SC797CE\\Programs",
                            "/Flashdisk/SC797CE/PROGRAMS"
                        ])
                    elif "SC797" in clean_r.upper():
                        # Automatic fallback to SECOM 777 Storage
                        dirs_to_try.extend([
                            "/Storage/SC777CE/Programs",
                            "/Storage/sc777ce/Programs",
                            "/storage/sc777ce/programs",
                            "\\Storage\\SC777CE\\Programs"
                        ])

                # Support OrgaTEX Central Network Share
                if ip == "192.168.1.95" or "DA01" in clean_no or "NETWORK" in str(remote_dir).upper():
                    dirs_to_try.extend([
                        "/Network/F/OT/PROGRAMS",
                        "/Network/F/OT/PROGRAM",
                        "/Network/F/OT/PROGS",
                        "/Network/F/OT/BATCH",
                        "\\Network\\F\\OT\\PROGRAMS"
                    ])

                for c in CANDIDATE_PROGRAM_DIRS:
                    if c not in dirs_to_try:
                        dirs_to_try.append(c)

                cwd_success_dir = None
                found_prg_files = []

                for target_d in dirs_to_try:
                    try:
                        ftp.cwd(target_d)
                        cwd_success_dir = target_d
                    except Exception:
                        try:
                            ftp.cwd(target_d.replace("/", "\\"))
                            cwd_success_dir = target_d.replace("/", "\\")
                        except Exception:
                            continue

                    # Once cwd succeeds, list files in this folder
                    current_prgs = []

                    # Method 1: Windows CE LIST parsing
                    try:
                        raw_lines = []
                        ftp.retrlines("LIST", raw_lines.append)
                        for line in raw_lines:
                            line_str = line.strip()
                            if not line_str or "<DIR>" in line_str.upper():
                                continue
                            parts = line_str.split()
                            if len(parts) >= 4:
                                fname = " ".join(parts[3:])
                            elif parts:
                                fname = parts[-1]
                            else:
                                continue
                            if fname.upper().endswith(".PRG"):
                                current_prgs.append(fname)
                    except Exception as e_list:
                        logger.warning(f"LIST failed in {target_d}: {e_list}")

                    # Method 2: NLST fallback
                    if not current_prgs:
                        try:
                            items = ftp.nlst()
                            for item in items:
                                base = os.path.basename(item.replace("\\", "/"))
                                if base.upper().endswith(".PRG"):
                                    current_prgs.append(base)
                        except Exception as e_nlst:
                            logger.warning(f"NLST failed in {target_d}: {e_nlst}")

                    if current_prgs:
                        resolved_remote_dir = cwd_success_dir
                        found_prg_files = list(dict.fromkeys(current_prgs))
                        break

                # Download all found PRG files directly using relative filename
                if found_prg_files:
                    logger.info(f"Found {len(found_prg_files)} PRG files in {resolved_remote_dir}: {found_prg_files}")
                    for pf in found_prg_files:
                        local_path = os.path.join(ref_dir, pf)
                        try:
                            bio = io.BytesIO()
                            ftp.retrbinary(f"RETR {pf}", bio.write)
                            raw_bytes = bio.getvalue()
                            with open(local_path, "wb") as f_out:
                                f_out.write(raw_bytes)

                            # Mirror to fallback or host if running in Docker
                            alt_dir = "/app/WORKSPACE_PROGRAM_MESIN" if "/sc777ce_root" in ref_dir else "/app/sc777ce_root/WORKSPACE_PROGRAM_MESIN"
                            alt_ref = os.path.join(alt_dir, folder_name, "03_CONTOH_PRG_DARI_HMI")
                            if os.path.isdir(alt_dir):
                                os.makedirs(alt_ref, exist_ok=True)
                                try:
                                    with open(os.path.join(alt_ref, pf), "wb") as f_alt:
                                        f_alt.write(raw_bytes)
                                except Exception:
                                    pass

                            downloaded.append({
                                "filename": pf,
                                "size_bytes": len(raw_bytes),
                                "remote_path": f"{resolved_remote_dir}/{pf}"
                            })
                        except Exception as dl_err:
                            logger.warning(f"Failed to download {pf}: {dl_err}")
                            failed.append({"filename": pf, "error": str(dl_err)})

                try:
                    ftp.quit()
                except Exception:
                    try:
                        ftp.close()
                    except Exception:
                        pass
            else:
                ftp_error_msg = "Login FTP ditolak oleh kontroler."
        except Exception as e:
            ftp_error_msg = str(e)
            logger.warning(f"FTP download error for {machine_no} ({ip}): {e}")

    # Step 2: Parse and register all .PRG files found locally in ref_dir and out_dir
    raw_store = {}
    if os.path.exists(meta_path):
        try:
            with open(meta_path, "r", encoding="utf-8") as f:
                raw_store = json.load(f)
        except Exception:
            raw_store = {}

    # Migrate any legacy flat keys ("141") into machine-scoped keys ("5A:141") so machines never collide
    custom_store: Dict[str, Any] = {}
    for k, v in raw_store.items():
        if not isinstance(v, dict):
            continue
        v_mc = str(v.get("machine_code") or (k.split(":", 1)[0] if ":" in str(k) else "TD12")).strip().upper().replace("MESIN_", "") or "TD12"
        v_pno = v.get("program_no") or (k.split(":", 1)[1] if ":" in str(k) else k)
        try:
            v_pno_norm = str(int(str(v_pno).strip()))
        except Exception:
            v_pno_norm = str(v_pno).strip()
        v["machine_code"] = v_mc
        custom_store[f"{v_mc}:{v_pno_norm}"] = v

    machine_compiled_dir = os.path.join(compiled_dir, clean_no)
    os.makedirs(machine_compiled_dir, exist_ok=True)

    seen_program_nos = set()
    machine_parsed_entries: List[Dict[str, Any]] = []
    for scan_dir in [ref_dir, out_dir]:
        if not os.path.exists(scan_dir):
            continue
        for fname in sorted(os.listdir(scan_dir)):
            if fname.upper().endswith(".PRG"):
                f_path = os.path.join(scan_dir, fname)
                try:
                    with open(f_path, "rb") as pf:
                        prg_data = pf.read()
                    parsed = parse_prg_binary(prg_data)
                    p_no = int(parsed["program_no"])
                    if p_no in seen_program_nos:
                        continue
                    seen_program_nos.add(p_no)

                    parsed["machine_code"] = clean_no
                    parsed["filename"] = fname
                    parsed["source"] = "FTP_HMI" if any(d["filename"] == fname for d in downloaded) else "LOCAL_WORKSPACE"

                    # Store in programs_custom.json keyed by MACHINE:PROGRAM_NO
                    custom_store[f"{clean_no}:{p_no}"] = parsed

                    # Store in machine-scoped compiled cache
                    c_path = os.path.join(machine_compiled_dir, f"M_{str(p_no).zfill(4)}.PRG")
                    with open(c_path, "wb") as cf:
                        cf.write(prg_data)

                    machine_parsed_entries.append(parsed)
                    parsed_programs.append({
                        "program_number": p_no,
                        "program_name": parsed.get("program_name"),
                        "filename": fname,
                        "machine_code": clean_no,
                        "total_steps": len(parsed.get("steps", [])),
                        "file_size": len(prg_data)
                    })
                except Exception as parse_err:
                    logger.warning(f"Failed to parse {fname}: {parse_err}")

    # Save updated custom store
    try:
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(custom_store, f, indent=2)
    except Exception as e:
        logger.error(f"Failed to write custom store: {e}")

    # Synchronize updated programs AND their steps/functions/parameters to DB (UPDATE existing, NEVER create duplicate on same machine)
    try:
        from ..database import get_db
        from ..models.schema_pg import ProgramComponent, ProgramComponentItem, ProgramComponent2Group, Step, StepFunction, StepFunctionParameter
        from ..services.db_sync_service import DBSyncService

        for db in get_db():
            # Load all existing Level 1 programs for this machine and deduplicate if any exist
            existing_rows = [
                r for r in db.query(ProgramComponent).filter(ProgramComponent.level == 1).order_by(ProgramComponent.id.asc()).all()
                if DBSyncService._norm_machine(r.machine_code) == clean_no
            ]
            by_pno: Dict[str, ProgramComponent] = {}
            for r in existing_rows:
                n_norm = DBSyncService._norm_prog_no(r.number)
                if n_norm in by_pno:
                    keeper = by_pno[n_norm]
                    db.query(ProgramComponentItem).filter(
                        ProgramComponentItem.parent_component_id == r.id
                    ).update({"parent_component_id": keeper.id}, synchronize_session=False)
                    db.query(ProgramComponentItem).filter(
                        ProgramComponentItem.program_component_id == r.id
                    ).update({"program_component_id": keeper.id}, synchronize_session=False)
                    db.query(ProgramComponent2Group).filter(
                        ProgramComponent2Group.program_component_id == r.id
                    ).update({"program_component_id": keeper.id}, synchronize_session=False)
                    db.delete(r)
                else:
                    r.machine_code = clean_no
                    r.number = n_norm
                    by_pno[n_norm] = r
            db.flush()

            for parsed in machine_parsed_entries:
                p_no_str = str(int(parsed["program_no"]))
                p_row = by_pno.get(p_no_str)
                if p_row:
                    # UPDATE existing record in place — never insert a duplicate
                    if parsed.get("program_name"):
                        p_row.name = parsed["program_name"]
                    p_row.machine_code = clean_no
                    p_row.number = p_no_str
                    p_row.modification_time = datetime.utcnow()
                else:
                    p_row = ProgramComponent(
                        number=p_no_str,
                        name=parsed.get("program_name") or f"PROGRAM #{p_no_str}",
                        level=1,
                        type=1,
                        machine_code=clean_no
                    )
                    db.add(p_row)
                    db.flush()
                    by_pno[p_no_str] = p_row

                steps_data = parsed.get("steps") or []
                if steps_data:
                    # Replace existing steps cleanly (ORM cascade removes step_functions & parameters)
                    for old_s in list(p_row.steps):
                        db.delete(old_s)
                    db.flush()

                    for st in steps_data:
                        new_s = Step(
                            position=int(st.get("step_no") or 1),
                            parent_component_id=p_row.id,
                            label=str(st.get("label") or f"Langkah {st.get('step_no', 1)}")[:100],
                            summary_temp=st.get("summary_temp"),
                            summary_time_min=st.get("summary_time_min") or 0.0,
                            summary_water_l=st.get("summary_water_l") or 0.0,
                        )
                        db.add(new_s)
                        db.flush()

                        for fn in st.get("functions") or []:
                            new_fn = StepFunction(
                                step_id=new_s.id,
                                resource_number=int(fn.get("column") or 1),
                                function_number=int(fn.get("function_id") or 0),
                                function_name=str(fn.get("name") or "")[:100],
                                acknowledge=int(fn.get("flags") or 0),
                            )
                            db.add(new_fn)
                            db.flush()

                            for p_idx, p_val in enumerate(fn.get("params") or []):
                                try:
                                    f_val = float(p_val)
                                except Exception:
                                    f_val = 0.0
                                db.add(StepFunctionParameter(
                                    step_function_id=new_fn.id,
                                    function_parameter_number=p_idx + 1,
                                    value=f_val,
                                ))
            db.commit()
            break
    except Exception as e_db:
        logger.warning(f"Failed to sync ProgramComponent & steps to PostgreSQL: {e_db}")

    total_programs = len(parsed_programs)
    success = total_programs > 0 or len(downloaded) > 0

    if len(downloaded) > 0:
        msg = f"Berhasil mengunduh {len(downloaded)} berkas .PRG dari kontroler Mesin {clean_no} ({ip}) dan dimuat ke sistem!"
    elif total_programs > 0:
        msg = f"Ditemukan {total_programs} berkas .PRG di folder workspace Mesin {clean_no} dan berhasil dimuat ke sistem."
        if ftp_error_msg:
            msg += f" (Koneksi FTP langsung ke {ip} gagal/offline: {ftp_error_msg})"
    else:
        msg = f"Gagal mengunduh program: Kontroler Mesin {clean_no} di {ip}:{ftp_port} tidak merespon/offline ({ftp_error_msg or 'File .PRG tidak ditemukan di folder remote'})."

    return {
        "success": success,
        "machine_no": clean_no,
        "folder_name": folder_name,
        "ip_address": ip,
        "remote_dir": resolved_remote_dir,
        "downloaded_count": len(downloaded),
        "downloaded": downloaded,
        "failed": failed,
        "programs_loaded_count": total_programs,
        "programs": parsed_programs,
        "message": msg
    }


_SINGLE_PRG_ATTEMPT_CACHE: Dict[tuple, float] = {}
_SINGLE_PRG_COOLDOWN_SEC = 120.0


def download_single_program_from_hmi_to_db(
    db,
    machine_no: str,
    prog_no: int,
    ip: Optional[str] = None,
    ftp_port: int = 21,
    remote_dir: Optional[str] = None,
    timeout: float = 4.0,
) -> Optional[Dict[str, Any]]:
    """
    Downloads a single missing M_XXXX.PRG file from the machine's SETEX HMI via FTP
    (or local workspace fallback), parses it, and persists it into PostgreSQL
    (program_components, steps, step_functions, step_function_parameters).
    Protected by a cooldown cache per (machine_no, prog_no) to avoid hammering Windows CE FTP.
    """
    import time as _time
    from io import BytesIO
    from ..utils.secom_codec import parse_prg_binary
    from ..models.schema_pg import (
        Machine,
        ProgramComponent,
        Step,
        StepFunction,
        StepFunctionParameter,
    )

    clean_no = (machine_no or "").strip().upper().replace("MESIN_", "")
    if not clean_no or not prog_no or int(prog_no) <= 0:
        return None
    pno_int = int(prog_no)
    p_no_str = str(pno_int)
    target_fname = f"M_{pno_int:04d}.PRG"

    cache_key = (clean_no, pno_int)
    now_ts = _time.monotonic()
    last_try = _SINGLE_PRG_ATTEMPT_CACHE.get(cache_key)
    if last_try and (now_ts - last_try) < _SINGLE_PRG_COOLDOWN_SEC:
        return None
    _SINGLE_PRG_ATTEMPT_CACHE[cache_key] = now_ts

    # Resolve IP & controller folder from DB if not provided
    if not ip:
        try:
            m_row = db.query(Machine).filter(Machine.machine_no == clean_no).first()
            if m_row:
                ip = m_row.ip_address
                ftp_port = m_row.ftp_port or ftp_port
                if not remote_dir and m_row.controller_type and "797" in m_row.controller_type.upper():
                    remote_dir = "/Flashdisk/SC797CE/Programs"
        except Exception:
            pass

    raw_bytes: Optional[bytes] = None
    source_used = None

    # 1. Try local workspace copy first (fast, zero network)
    try:
        m_dir = ensure_machine_workspace(clean_no)
        ref_dir = os.path.join(m_dir, "03_CONTOH_PRG_DARI_HMI")
        out_dir = os.path.join(m_dir, "04_HASIL_PROGRAM_CELUP")
        os.makedirs(ref_dir, exist_ok=True)
        for d in (ref_dir, out_dir):
            if os.path.isdir(d):
                for fn in os.listdir(d):
                    if fn.upper() == target_fname.upper():
                        with open(os.path.join(d, fn), "rb") as f:
                            raw_bytes = f.read()
                        source_used = "local_workspace"
                        break
            if raw_bytes:
                break
    except Exception:
        ref_dir = None

    # 2. Download single .PRG from HMI via FTP if not found locally
    if not raw_bytes and ip:
        ftp = None
        try:
            ftp = ftplib.FTP(timeout=timeout)
            ftp.connect(ip, int(ftp_port or 21))
            logged_in = False
            for u, p in [("", ""), ("anonymous", ""), ("setex", "setex"), ("SETEX", "SETEX"), ("admin", "admin")]:
                try:
                    if u:
                        ftp.login(u, p)
                    else:
                        ftp.login()
                    logged_in = True
                    break
                except Exception:
                    continue

            if logged_in:
                try:
                    ftp.set_pasv(True)
                except Exception:
                    pass
                try:
                    ftp.voidcmd("TYPE I")
                except Exception:
                    pass

                dirs_to_try = []
                if remote_dir:
                    clean_r = remote_dir.strip().rstrip("/\\")
                    dirs_to_try.extend([clean_r, clean_r.replace("/", "\\")])
                for c in CANDIDATE_PROGRAM_DIRS:
                    if c not in dirs_to_try:
                        dirs_to_try.append(c)

                fname_variants = [target_fname, target_fname.lower(), f"m_{pno_int:04d}.prg"]
                for target_d in dirs_to_try:
                    try:
                        ftp.cwd(target_d)
                    except Exception:
                        try:
                            ftp.cwd(target_d.replace("/", "\\"))
                        except Exception:
                            continue

                    for fn_try in fname_variants:
                        buf = BytesIO()
                        try:
                            ftp.retrbinary(f"RETR {fn_try}", buf.write)
                            data_b = buf.getvalue()
                            if data_b and len(data_b) >= 64:
                                raw_bytes = data_b
                                source_used = f"ftp://{ip}:{ftp_port}{target_d}/{fn_try}"
                                break
                        except Exception:
                            continue
                    if raw_bytes:
                        break
        except Exception as e_ftp:
            logger.warning(f"Auto-download {target_fname} from {clean_no} ({ip}) failed: {e_ftp}")
        finally:
            if ftp:
                try:
                    ftp.quit()
                except Exception:
                    try:
                        ftp.close()
                    except Exception:
                        pass

        # Save downloaded .PRG into local workspace cache
        if raw_bytes and ref_dir:
            try:
                with open(os.path.join(ref_dir, target_fname), "wb") as wf:
                    wf.write(raw_bytes)
            except Exception:
                pass

    if not raw_bytes:
        return None

    # 3. Parse binary .PRG and persist into PostgreSQL
    try:
        parsed = parse_prg_binary(raw_bytes)
        if not parsed or not parsed.get("steps"):
            return None

        prog_name = (parsed.get("program_name") or f"PROGRAM #{p_no_str}").strip()
        p_row = (
            db.query(ProgramComponent)
            .filter(
                ProgramComponent.level == 1,
                ProgramComponent.machine_code == clean_no,
                ProgramComponent.number == p_no_str,
            )
            .first()
        )
        if p_row:
            p_row.name = prog_name
            p_row.modification_time = datetime.utcnow()
            for old_s in list(p_row.steps):
                db.delete(old_s)
            db.flush()
        else:
            p_row = ProgramComponent(
                number=p_no_str,
                name=prog_name,
                level=1,
                type=1,
                machine_code=clean_no,
            )
            db.add(p_row)
            db.flush()

        for st in parsed.get("steps") or []:
            new_s = Step(
                position=int(st.get("step_no") or 1),
                parent_component_id=p_row.id,
                label=str(st.get("label") or f"Langkah {st.get('step_no', 1)}")[:100],
                summary_temp=st.get("summary_temp"),
                summary_time_min=st.get("summary_time_min") or 0.0,
                summary_water_l=st.get("summary_water_l") or 0.0,
            )
            db.add(new_s)
            db.flush()

            for fn in st.get("functions") or []:
                new_fn = StepFunction(
                    step_id=new_s.id,
                    resource_number=int(fn.get("column") or 1),
                    function_number=int(fn.get("function_id") or 0),
                    function_name=str(fn.get("name") or "")[:100],
                    acknowledge=int(fn.get("flags") or 0),
                )
                db.add(new_fn)
                db.flush()

                for p_idx, p_val in enumerate(fn.get("params") or []):
                    try:
                        f_val = float(p_val)
                    except Exception:
                        f_val = 0.0
                    db.add(StepFunctionParameter(
                        step_function_id=new_fn.id,
                        function_parameter_number=p_idx + 1,
                        value=f_val,
                    ))

        db.commit()
        logger.info(
            f"Auto-downloaded & saved {target_fname} ({prog_name}, {len(parsed.get('steps') or [])} steps) "
            f"for machine {clean_no} to PostgreSQL from {source_used}"
        )
        return parsed
    except Exception as e_save:
        logger.warning(f"Failed to parse/save auto-downloaded {target_fname} for {clean_no}: {e_save}")
        try:
            db.rollback()
        except Exception:
            pass
        return None
