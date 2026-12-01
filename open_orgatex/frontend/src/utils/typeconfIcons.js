import React from 'react';
import {
  PlayCircle,
  StopCircle,
  Prohibit,
  PlusCircle,
  CheckCircle,
  ArrowBendDownLeft,
  ArrowBendUpRight,
  TrayArrowDown,
  TrayArrowUp,
  Flask,
  PaintBucket,
  Eyedropper,
  Syringe,
  TestTube,
  Waves,
  Drop,
  FloppyDisk,
  BookmarkSimple,
  ArrowLineDown,
  Fire,
  Shower,
  ArrowsClockwise,
  Sparkle,
  DropHalfBottom,
  Snowflake,
  Fan,
  HandPalm,
  CheckSquare,
  Funnel,
  ThermometerSimple,
  Timer,
  Gauge,
  Hourglass,
  Play,
  Checks,
  BellRinging,
  Cylinder,
  ArrowsCounterClockwise,
  Cube
} from '@phosphor-icons/react';

// Helper kecil untuk ID 727 (Turbidi Rinse)
function EyeDropperWrapper(props) {
  return React.createElement(Eyedropper, props);
}

export const FUNCTION_ICON_MAP = {
  // ================= SYSTEM =================
  1:   { icon: PlayCircle, color: 'text-emerald-600 dark:text-emerald-400', bgColor: 'bg-emerald-50 dark:bg-emerald-950/45', borderColor: 'border-emerald-200 dark:border-emerald-700/60', category: 'System' }, // Program Start
  2:   { icon: StopCircle, color: 'text-rose-600 dark:text-rose-400', bgColor: 'bg-rose-50 dark:bg-rose-950/45', borderColor: 'border-rose-200 dark:border-rose-700/60', category: 'System' }, // Program End
  3:   { icon: Prohibit, color: 'text-slate-400 dark:text-slate-400', bgColor: 'bg-slate-50 dark:bg-slate-800/80', borderColor: 'border-slate-200 dark:border-slate-600/70', category: 'System' }, // No Operation
  4:   { icon: PlusCircle, color: 'text-teal-600 dark:text-teal-400', bgColor: 'bg-teal-50 dark:bg-teal-950/45', borderColor: 'border-teal-200 dark:border-teal-700/60', badge: '+ADD', category: 'System' }, // Addition Start
  5:   { icon: CheckCircle, color: 'text-teal-700 dark:text-teal-300', bgColor: 'bg-teal-50 dark:bg-teal-950/45', borderColor: 'border-teal-200 dark:border-teal-700/60', badge: 'END', category: 'System' }, // Addition End

  // ================= MAIN TANK: FILL & LEVEL =================
  702: { icon: Drop, color: 'text-sky-600 dark:text-sky-400', bgColor: 'bg-sky-50 dark:bg-sky-950/45', borderColor: 'border-sky-200 dark:border-sky-700/60', badge: 'QTY', category: 'Fill' }, // Fill Quantity
  703: { icon: Waves, color: 'text-blue-600 dark:text-blue-400', bgColor: 'bg-blue-50 dark:bg-blue-950/45', borderColor: 'border-blue-200 dark:border-blue-700/60', badge: 'ANA', category: 'Fill' }, // Fill Analog Level
  704: { icon: ArrowBendDownLeft, color: 'text-indigo-600 dark:text-indigo-400', bgColor: 'bg-indigo-50 dark:bg-indigo-950/45', borderColor: 'border-indigo-200 dark:border-indigo-700/60', badge: 'ST→MT', category: 'Fill' }, // Fill (ST -> MT)
  705: { icon: FloppyDisk, color: 'text-cyan-700 dark:text-cyan-300', bgColor: 'bg-cyan-50 dark:bg-cyan-950/45', borderColor: 'border-cyan-200 dark:border-cyan-700/60', badge: 'LVL', category: 'Fill' }, // Save Level
  706: { icon: BookmarkSimple, color: 'text-cyan-600 dark:text-cyan-400', bgColor: 'bg-cyan-50 dark:bg-cyan-950/45', borderColor: 'border-cyan-200 dark:border-cyan-700/60', badge: 'MEMO', category: 'Fill' }, // Memo Level Fill
  707: { icon: Waves, color: 'text-blue-600 dark:text-blue-400', bgColor: 'bg-blue-50 dark:bg-blue-950/45', borderColor: 'border-blue-200 dark:border-blue-700/60', badge: 'LVL', category: 'Fill' }, // Fill Analog Level (variant)

  // ================= MAIN TANK: DRAIN =================
  710: { icon: ArrowLineDown, color: 'text-amber-700 dark:text-amber-400', bgColor: 'bg-amber-50 dark:bg-amber-950/45', borderColor: 'border-amber-200 dark:border-amber-700/60', badge: 'LVL', category: 'Drain' }, // Level Drain
  711: { icon: Fire, color: 'text-orange-600 dark:text-orange-400', bgColor: 'bg-orange-50 dark:bg-orange-950/45', borderColor: 'border-orange-200 dark:border-orange-700/60', badge: 'HOT', category: 'Drain' }, // Hot Drain

  // ================= MAIN TANK: RINSE =================
  720: { icon: Waves, color: 'text-cyan-600 dark:text-cyan-400', bgColor: 'bg-cyan-50 dark:bg-cyan-950/45', borderColor: 'border-cyan-200 dark:border-cyan-700/60', badge: 'OVF', category: 'Rinse' }, // Overflow Rinse
  722: { icon: ArrowsClockwise, color: 'text-sky-600 dark:text-sky-400', bgColor: 'bg-sky-50 dark:bg-sky-950/45', borderColor: 'border-sky-200 dark:border-sky-700/60', badge: 'INT', category: 'Rinse' }, // Rinse Interval
  723: { icon: Sparkle, color: 'text-blue-600 dark:text-blue-400', bgColor: 'bg-blue-50 dark:bg-blue-950/45', borderColor: 'border-blue-200 dark:border-blue-700/60', badge: 'AI', category: 'Rinse' }, // Rinse intelligent
  725: { icon: DropHalfBottom, color: 'text-sky-600 dark:text-sky-400', bgColor: 'bg-sky-50 dark:bg-sky-950/45', borderColor: 'border-sky-200 dark:border-sky-700/60', badge: 'QTY', category: 'Rinse' }, // Rinse Quantity
  726: { icon: Shower, color: 'text-cyan-600 dark:text-cyan-400', bgColor: 'bg-cyan-50 dark:bg-cyan-950/45', borderColor: 'border-cyan-200 dark:border-cyan-700/60', badge: 'CYC', category: 'Rinse' }, // Rinse Cycles/Time
  727: { icon: EyeDropperWrapper, color: 'text-teal-600 dark:text-teal-400', bgColor: 'bg-teal-50 dark:bg-teal-950/45', borderColor: 'border-teal-200 dark:border-teal-700/60', badge: 'TURB', category: 'Rinse' }, // Turbidi Rinse
  728: { icon: Snowflake, color: 'text-indigo-500 dark:text-indigo-400', bgColor: 'bg-indigo-50 dark:bg-indigo-950/45', borderColor: 'border-indigo-200 dark:border-indigo-700/60', badge: 'COOL', category: 'Rinse' }, // Cool_Rinse

  // ================= DYEING & THERMAL =================
  810: { icon: Timer, color: 'text-violet-600 dark:text-violet-400', bgColor: 'bg-violet-50 dark:bg-violet-950/45', borderColor: 'border-violet-200 dark:border-violet-700/60', badge: 'TIME', category: 'Dyeing' }, // Run time
  811: { icon: ThermometerSimple, color: 'text-rose-600 dark:text-rose-400', bgColor: 'bg-rose-50 dark:bg-rose-950/45', borderColor: 'border-rose-200 dark:border-rose-700/60', badge: 'TEMP', category: 'Dyeing' }, // Temperature Control

  // ================= INJECT & DOSING =================
  119: { icon: ArrowBendDownLeft, color: 'text-purple-600 dark:text-purple-400', bgColor: 'bg-purple-50 dark:bg-purple-950/45', borderColor: 'border-purple-200 dark:border-purple-700/60', badge: 'ST1→MC', category: 'Inject ST' }, // ST1 --> MC
  732: { icon: Syringe, color: 'text-fuchsia-600 dark:text-fuchsia-400', bgColor: 'bg-fuchsia-50 dark:bg-fuchsia-950/45', borderColor: 'border-fuchsia-200 dark:border-fuchsia-700/60', badge: 'SALT1', category: 'Inject' }, // Inject Salt DT1
  733: { icon: Eyedropper, color: 'text-purple-600 dark:text-purple-400', bgColor: 'bg-purple-50 dark:bg-purple-950/45', borderColor: 'border-purple-200 dark:border-purple-700/60', badge: 'DOS1', category: 'Inject' }, // Dosing DT1
  737: { icon: Syringe, color: 'text-purple-700 dark:text-purple-300', bgColor: 'bg-purple-50 dark:bg-purple-950/45', borderColor: 'border-purple-200 dark:border-purple-700/60', badge: 'INJ1', category: 'Inject' }, // Inj DT1
  741: { icon: Syringe, color: 'text-pink-700 dark:text-pink-300', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'INJ2', category: 'Inject' }, // Inject DT2
  742: { icon: Syringe, color: 'text-rose-600 dark:text-rose-400', bgColor: 'bg-rose-50 dark:bg-rose-950/45', borderColor: 'border-rose-200 dark:border-rose-700/60', badge: 'SALT2', category: 'Inject' }, // Inject Salt DT2
  743: { icon: Eyedropper, color: 'text-pink-600 dark:text-pink-400', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'DOS2', category: 'Inject' }, // Dosing DT2
  756: { icon: Syringe, color: 'text-amber-600 dark:text-amber-400', bgColor: 'bg-amber-50 dark:bg-amber-950/45', borderColor: 'border-amber-200 dark:border-amber-700/60', badge: 'SD-SLT', category: 'Inject' }, // SD Salt

  // ================= OPERATOR CALL =================
  121: { icon: TrayArrowDown, color: 'text-yellow-700 dark:text-yellow-300', bgColor: 'bg-yellow-50 dark:bg-yellow-950/40', borderColor: 'border-yellow-300 dark:border-yellow-700/60', badge: 'LOAD', category: 'Operator Call' }, // Load
  122: { icon: TrayArrowUp, color: 'text-amber-700 dark:text-amber-300', bgColor: 'bg-amber-50 dark:bg-amber-950/40', borderColor: 'border-amber-300 dark:border-amber-700/60', badge: 'UNLD', category: 'Operator Call' }, // Unload
  134: { icon: PaintBucket, color: 'text-fuchsia-700 dark:text-fuchsia-300', bgColor: 'bg-fuchsia-50 dark:bg-fuchsia-950/40', borderColor: 'border-fuchsia-300 dark:border-fuchsia-700/60', badge: 'COL', category: 'Operator Call' }, // Colour
  135: { icon: Flask, color: 'text-purple-700 dark:text-purple-300', bgColor: 'bg-purple-50 dark:bg-purple-950/40', borderColor: 'border-purple-300 dark:border-purple-700/60', badge: 'CHEM', category: 'Operator Call' }, // Chemicals
  138: { icon: TestTube, color: 'text-emerald-700 dark:text-emerald-300', bgColor: 'bg-emerald-50 dark:bg-emerald-950/40', borderColor: 'border-emerald-300 dark:border-emerald-700/60', badge: 'SMPL', category: 'Operator Call' }, // Sample
  780: { icon: HandPalm, color: 'text-orange-700 dark:text-orange-300', bgColor: 'bg-orange-50 dark:bg-orange-950/40', borderColor: 'border-orange-300 dark:border-orange-700/60', badge: 'SALT', category: 'Operator Call' }, // Call Manual Salt
  782: { icon: CheckSquare, color: 'text-lime-700 dark:text-lime-300', bgColor: 'bg-lime-50 dark:bg-lime-950/40', borderColor: 'border-lime-300 dark:border-lime-700/60', badge: 'pH', category: 'Operator Call' }, // Check pH
  783: { icon: Funnel, color: 'text-yellow-700 dark:text-yellow-300', bgColor: 'bg-yellow-50 dark:bg-yellow-950/40', borderColor: 'border-yellow-300 dark:border-yellow-700/60', badge: 'FLTR', category: 'Operator Call' }, // Check Filter
  784: { icon: ThermometerSimple, color: 'text-amber-700 dark:text-amber-300', bgColor: 'bg-amber-50 dark:bg-amber-950/40', borderColor: 'border-amber-300 dark:border-amber-700/60', badge: 'LD-T', category: 'Operator Call' }, // Load-Temp.Control

  // ================= PUMP & WINCH & SPRAY =================
  760: { icon: Fan, color: 'text-blue-700 dark:text-blue-400', bgColor: 'bg-blue-50 dark:bg-blue-950/45', borderColor: 'border-blue-200 dark:border-blue-700/60', badge: 'PUMP', category: 'Pump' }, // Pump
  761: { icon: Gauge, color: 'text-slate-700 dark:text-slate-200', bgColor: 'bg-slate-100 dark:bg-slate-800/80', borderColor: 'border-slate-300 dark:border-slate-600/70', badge: 'W 1-4', category: 'Winch' }, // Winch speed 1-4
  762: { icon: Gauge, color: 'text-slate-700 dark:text-slate-200', bgColor: 'bg-slate-100 dark:bg-slate-800/80', borderColor: 'border-slate-300 dark:border-slate-600/70', badge: 'W 5-8', category: 'Winch' }, // Winch speed 5-8
  888: { icon: Gauge, color: 'text-slate-800 dark:text-slate-200', bgColor: 'bg-slate-100 dark:bg-slate-800/80', borderColor: 'border-slate-300 dark:border-slate-600/70', badge: 'WINCH', category: 'Winch' }, // Winch speed
  800: { icon: Shower, color: 'text-cyan-700 dark:text-cyan-300', bgColor: 'bg-cyan-50 dark:bg-cyan-950/45', borderColor: 'border-cyan-200 dark:border-cyan-700/60', badge: 'VSP3', category: 'Spray' }, // Spray VSP3/Bypass

  // ================= ADDITION TANK 1 (DT1 / ADD1) =================
  516: { icon: Checks, color: 'text-blue-700 dark:text-sky-300', bgColor: 'bg-blue-50 dark:bg-sky-950/45', borderColor: 'border-blue-200 dark:border-sky-700/60', badge: 'DT1 OK', category: 'Addition Tank 1' }, // Prep. DT1 ->MT ok
  653: { icon: Hourglass, color: 'text-blue-600 dark:text-sky-400', bgColor: 'bg-blue-50 dark:bg-sky-950/45', borderColor: 'border-blue-200 dark:border-sky-700/60', badge: 'DT1', category: 'Addition Tank 1' }, // Wait DT1
  654: { icon: Play, color: 'text-blue-600 dark:text-sky-400', bgColor: 'bg-blue-50 dark:bg-sky-950/45', borderColor: 'border-blue-200 dark:border-sky-700/60', badge: 'DT1', category: 'Addition Tank 1' }, // Go DT1
  656: { icon: BellRinging, color: 'text-blue-700 dark:text-sky-300', bgColor: 'bg-blue-50 dark:bg-sky-950/45', borderColor: 'border-blue-200 dark:border-sky-700/60', badge: 'PREP1', category: 'Addition Tank 1' }, // Preparationcall ADD1
  730: { icon: ArrowBendUpRight, color: 'text-blue-600 dark:text-sky-400', bgColor: 'bg-blue-50 dark:bg-sky-950/45', borderColor: 'border-blue-200 dark:border-sky-700/60', badge: 'AT1', category: 'Addition Tank 1' }, // Fill OR Return AT1
  734: { icon: ArrowsCounterClockwise, color: 'text-blue-600 dark:text-sky-400', bgColor: 'bg-blue-50 dark:bg-sky-950/45', borderColor: 'border-blue-200 dark:border-sky-700/60', badge: 'MIX1', category: 'Addition Tank 1' }, // Mixing AT1
  735: { icon: Fan, color: 'text-blue-600 dark:text-sky-400', bgColor: 'bg-blue-50 dark:bg-sky-950/45', borderColor: 'border-blue-200 dark:border-sky-700/60', badge: 'STIR1', category: 'Addition Tank 1' }, // Stirrer AT1
  736: { icon: ArrowLineDown, color: 'text-blue-700 dark:text-sky-300', bgColor: 'bg-blue-50 dark:bg-sky-950/45', borderColor: 'border-blue-200 dark:border-sky-700/60', badge: 'DRN1', category: 'Addition Tank 1' }, // Drain AT1

  // ================= ADDITION TANK 2 (DT2 / AT2) =================
  536: { icon: Checks, color: 'text-pink-700 dark:text-pink-300', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'DT2 OK', category: 'Addition Tank 2' }, // Prep. DT2 ->MT ok
  663: { icon: Hourglass, color: 'text-pink-600 dark:text-pink-400', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'DT2', category: 'Addition Tank 2' }, // Wait AT1/DT2
  664: { icon: Play, color: 'text-pink-600 dark:text-pink-400', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'DT2', category: 'Addition Tank 2' }, // Go DT2
  666: { icon: BellRinging, color: 'text-pink-700 dark:text-pink-300', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'PREP2', category: 'Addition Tank 2' }, // Call Prep.DT2
  740: { icon: ArrowBendUpRight, color: 'text-pink-600 dark:text-pink-400', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'AT2', category: 'Addition Tank 2' }, // Fill OR Return AT2
  744: { icon: ArrowsCounterClockwise, color: 'text-pink-600 dark:text-pink-400', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'MIX2', category: 'Addition Tank 2' }, // Mixing DT2
  745: { icon: Fan, color: 'text-pink-600 dark:text-pink-400', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'STIR2', category: 'Addition Tank 2' }, // Stirrer DT2
  746: { icon: ArrowLineDown, color: 'text-pink-700 dark:text-pink-300', bgColor: 'bg-pink-50 dark:bg-pink-950/45', borderColor: 'border-pink-200 dark:border-pink-700/60', badge: 'DRN2', category: 'Addition Tank 2' }, // Drain DT2

  // ================= STOCK TANK 1 (ST1) =================
  551: { icon: ArrowLineDown, color: 'text-emerald-700 dark:text-teal-300', bgColor: 'bg-emerald-50 dark:bg-teal-950/45', borderColor: 'border-emerald-200 dark:border-teal-700/60', badge: 'DRN-ST', category: 'Stock Tank 1' }, // Drain ST1
  676: { icon: BellRinging, color: 'text-emerald-700 dark:text-teal-300', bgColor: 'bg-emerald-50 dark:bg-teal-950/45', borderColor: 'border-emerald-200 dark:border-teal-700/60', badge: 'PRP-ST', category: 'Stock Tank 1' }, // Call Prep. ST1
  678: { icon: Cylinder, color: 'text-emerald-600 dark:text-teal-400', bgColor: 'bg-emerald-50 dark:bg-teal-950/45', borderColor: 'border-emerald-200 dark:border-teal-700/60', badge: 'ST-QTY', category: 'Stock Tank 1' }, // Fill ST1 Quantity
  679: { icon: Cylinder, color: 'text-emerald-600 dark:text-teal-400', bgColor: 'bg-emerald-50 dark:bg-teal-950/45', borderColor: 'border-emerald-200 dark:border-teal-700/60', badge: 'ST-LVL', category: 'Stock Tank 1' }, // Fill ST1 Level
  750: { icon: ThermometerSimple, color: 'text-emerald-700 dark:text-teal-300', bgColor: 'bg-emerald-50 dark:bg-teal-950/45', borderColor: 'border-emerald-200 dark:border-teal-700/60', badge: 'ST-HT', category: 'Stock Tank 1' }, // ST Fill-Heat
  752: { icon: Fire, color: 'text-orange-600 dark:text-orange-400', bgColor: 'bg-orange-50 dark:bg-orange-950/45', borderColor: 'border-orange-200 dark:border-orange-700/60', badge: 'HT-OVF', category: 'Stock Tank 1' }, // Heat Over Flow time
  753: { icon: Fire, color: 'text-orange-600 dark:text-orange-400', bgColor: 'bg-orange-50 dark:bg-orange-950/45', borderColor: 'border-orange-200 dark:border-orange-700/60', badge: 'HT-INT', category: 'Stock Tank 1' }, // Heat Rinse Inverval
  754: { icon: Fire, color: 'text-orange-600 dark:text-orange-400', bgColor: 'bg-orange-50 dark:bg-orange-950/45', borderColor: 'border-orange-200 dark:border-orange-700/60', badge: 'HT-CYC', category: 'Stock Tank 1' }  // HeatRineFabricCycles
};

export function getFunctionIconMeta(funcId, funcDef = null) {
  const entry = FUNCTION_ICON_MAP[Number(funcId)];
  const name = funcDef?.name || funcDef?.name_local || `Fungsi #${funcId}`;
  const short = name.length > 12 ? `${name.slice(0, 11).trim()}…` : name;

  if (entry) {
    return {
      ...entry,
      short,
      name
    };
  }

  return {
    icon: Cube,
    color: 'text-slate-600 dark:text-slate-300',
    bgColor: 'bg-slate-50 dark:bg-slate-800/80',
    borderColor: 'border-slate-200 dark:border-slate-600/70',
    badge: `ID ${funcId}`,
    category: 'General',
    short,
    name
  };
}

/**
 * Bangun array parameter awal dari definisi TYPECONF.CNF (memakai min atau pilihan pertama).
 */
export function buildDefaultParams(funcDef, parametersMap = {}, textChoices = {}) {
  const paramsMeta = funcDef?.parameters || [];
  return paramsMeta.slice(0, 6).map((pMeta) => {
    const pDef = parametersMap[String(pMeta.definition_id)];
    if (!pDef) return 0;
    if (pDef.scale?.mode === 16) {
      const tg = pDef.scale2?.text_group ?? pDef.scale?.text_table_id;
      const choices = textChoices[String(tg)] || [];
      if (choices.length > 0) return Number(choices[0].value ?? 0);
    }
    const minVal = pDef.scale?.min ?? pDef.min ?? 0;
    return Number.isFinite(Number(minVal)) ? Number(minVal) : 0;
  });
}

/**
 * Ringkasan singkat nilai parameter untuk ditampilkan di dalam kotak grid.
 */
export function getCompactParamBadge(fn, funcDef, parametersMap = {}, textChoices = {}) {
  if (!fn) return '';
  const fId = Number(fn.function_id);
  const params = fn.params || [];
  if (fId === 1 || fId === 2 || fId === 3 || fId === 4 || fId === 5) return '';
  if (fId === 811 || fId === 784) {
    return `${params[0] ?? 0}°C · ${params[2] ?? 0}m`;
  }
  if (fId === 810) {
    return `${params[0] ?? 0} min`;
  }
  if (fId === 702 || fId === 707 || fId === 678 || fId === 679) {
    return `${params[1] ?? params[0] ?? 0}`;
  }
  if (fId === 760) {
    return `${params[0] ?? 0}%`;
  }
  if (fId === 761 || fId === 762 || fId === 888) {
    return `${params[0] ?? 0}`;
  }
  if (params.length > 0) {
    const firstDef = funcDef?.parameters?.[0]
      ? parametersMap[String(funcDef.parameters[0].definition_id)]
      : null;
    if (firstDef?.scale?.mode === 16) {
      const tg = firstDef.scale2?.text_group ?? firstDef.scale?.text_table_id;
      const choice = (textChoices[String(tg)] || []).find((c) => Number(c.value) === Number(params[0]));
      const choiceLabel = choice?.label || choice?.text;
      if (choiceLabel) return choiceLabel.slice(0, 10);
    }
    const unit = firstDef?.unit ? ` ${firstDef.unit}` : '';
    return `${params[0]}${unit}`.trim();
  }
  return '';
}

/**
 * Urutan baris grid dari atas ke bawah:
 * Sub-program / Resource paralel di atas (Slot 6 -> 2),
 * Program Utama (Slot 1 / main tank) selalu paling bawah.
 */
export function getOrderedResourceRows(resourcesMap = {}) {
  const numericIds = Object.keys(resourcesMap)
    .map((k) => Number(k))
    .filter((id) => !Number.isNaN(id) && id >= 1);

  const subIds = numericIds.filter((id) => id !== 1).sort((a, b) => b - a);
  const ordered = [...subIds, 1];

  const SLOT_META = {
    1: { icon: Waves, color: 'text-emerald-700 dark:text-emerald-300', bgColor: 'bg-emerald-50 dark:bg-emerald-950/70', borderColor: 'border-emerald-300 dark:border-emerald-700/70' },
    2: { icon: Fan, color: 'text-blue-700 dark:text-blue-300', bgColor: 'bg-blue-50 dark:bg-blue-950/70', borderColor: 'border-blue-300 dark:border-blue-700/70' },
    3: { icon: Gauge, color: 'text-slate-700 dark:text-slate-200', bgColor: 'bg-slate-50 dark:bg-slate-800/80', borderColor: 'border-slate-300 dark:border-slate-600/70' },
    4: { icon: Flask, color: 'text-blue-700 dark:text-sky-300', bgColor: 'bg-blue-50 dark:bg-sky-950/70', borderColor: 'border-blue-300 dark:border-sky-700/70' },
    5: { icon: TestTube, color: 'text-pink-700 dark:text-pink-300', bgColor: 'bg-pink-50 dark:bg-pink-950/70', borderColor: 'border-pink-300 dark:border-pink-700/70' },
    6: { icon: Cylinder, color: 'text-emerald-700 dark:text-teal-300', bgColor: 'bg-emerald-50 dark:bg-teal-950/70', borderColor: 'border-emerald-300 dark:border-teal-700/70' }
  };

  return ordered.map((id) => {
    const res = resourcesMap[String(id)] || {};
    const isMain = id === 1;
    const slotMeta = SLOT_META[id] || { icon: Cube, color: 'text-slate-600 dark:text-slate-300', bgColor: 'bg-slate-50 dark:bg-slate-800/80', borderColor: 'border-slate-300 dark:border-slate-600/70' };
    return {
      id,
      name: res.name || (isMain ? 'main tank' : `Slot ${id}`),
      shortName: isMain ? 'Main Tank' : (res.name || `Slot ${id}`),
      isMain,
      roleLabel: isMain ? 'PROGRAM UTAMA' : 'SUB PROGRAM',
      icon: slotMeta.icon,
      color: slotMeta.color,
      bgColor: slotMeta.bgColor,
      borderColor: slotMeta.borderColor
    };
  });
}
