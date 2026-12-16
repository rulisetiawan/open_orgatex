import {
  ArrowBendUpLeft,
  ArrowLineDown,
  ArrowsClockwise,
  ArrowsCounterClockwise,
  ArrowsLeftRight,
  BellRinging,
  BookmarkSimple,
  Broom,
  Calculator,
  CheckCircle,
  Checks,
  ClipboardText,
  Cube,
  Cylinder,
  Drop,
  Eyedropper,
  Fan,
  Fire,
  Flag,
  Flask,
  Funnel,
  Gauge,
  HandPalm,
  Hourglass,
  Minus,
  PaintBucket,
  Play,
  PlusCircle,
  Shower,
  SkipForward,
  Snowflake,
  Sparkle,
  Spiral,
  Stack,
  Stop,
  Syringe,
  Tag,
  TestTube,
  ThermometerHot,
  ThermometerSimple,
  Timer,
  ToggleLeft,
  ToggleRight,
  TrayArrowDown,
  TrayArrowUp,
  Waves,
  Wind
} from '@phosphor-icons/react';

/** Satu warna untuk satu jenis pekerjaan. tile = kotak ikon, text = nilai parameter. */
export const FUNCTION_GROUPS = {
  water: { label: 'Isi air', tile: 'bg-blue-500', text: 'text-blue-700 dark:text-blue-300' },
  rinse: { label: 'Bilas', tile: 'bg-aqua-500', text: 'text-aqua-700 dark:text-aqua-300' },
  drain: { label: 'Buang', tile: 'bg-amber-600', text: 'text-amber-700 dark:text-amber-300' },
  heat: { label: 'Suhu', tile: 'bg-red-500', text: 'text-red-700 dark:text-red-300' },
  chem: { label: 'Obat dan dosing', tile: 'bg-plum-500', text: 'text-plum-700 dark:text-plum-300' },
  operator: { label: 'Operator', tile: 'bg-green-600', text: 'text-green-700 dark:text-green-300' },
  motion: { label: 'Pompa dan gerak', tile: 'bg-slate-600 dark:bg-slate-500', text: 'text-slate-600 dark:text-slate-300' },
  control: { label: 'Kontrol', tile: 'bg-slate-400', text: 'text-slate-600 dark:text-slate-300' }
};

/**
 * Ikon dipilih dari nama fungsi, bukan nomornya: nomor yang sama bisa berarti lain di mesin lain
 * (720 = Overflow Rinse di 16F, Fill Level ST di 1A). Aturan pertama yang cocok dipakai,
 * jadi yang khusus ditulis lebih dulu.
 */
const RULES = [
  // Kerangka program
  [/^program start/, Play, 'control', 'bg-green-600'],
  [/^program end/, Stop, 'control', 'bg-red-600'],
  [/no operation|para\. func/, Minus, 'control'],
  [/^addition start/, PlusCircle, 'chem'],
  [/^addition end/, CheckCircle, 'chem'],
  [/^label/, Tag, 'control'],
  [/^jump/, SkipForward, 'control'],
  [/calculation/, Calculator, 'control'],
  [/machine clear on/, ToggleRight, 'control'],
  [/machine clear off/, ToggleLeft, 'control'],

  // Operator dan persiapan
  [/call|preparationcall/, BellRinging, 'operator'],
  [/^prep.* ok/, Checks, 'operator'],
  [/^wait/, Hourglass, 'control'],
  [/^go\b/, Play, 'operator'],
  [/start batch/, Flag, 'operator'],
  [/^unload/, TrayArrowUp, 'operator'],
  [/^load/, TrayArrowDown, 'operator'],
  [/^sample/, TestTube, 'operator'],
  [/filter/, Funnel, 'operator'],
  [/ph ctrl/, Eyedropper, 'chem'],
  [/\bph\b|h2o2/, Eyedropper, 'operator'],
  [/check/, ClipboardText, 'operator'],
  [/^stop/, HandPalm, 'operator'],

  // Warna, obat, garam
  [/^colou?r/, PaintBucket, 'chem'],
  [/dyes|chemical/, Flask, 'chem'],
  [/dosing/, Eyedropper, 'chem'],
  [/\binj(ect)?\b/, Syringe, 'chem'],
  [/salt|soda/, Stack, 'chem'],
  [/cycle feed/, ArrowsClockwise, 'chem'],

  // Buang, bilas
  [/(hot|ht)[ -]*drain/, ArrowLineDown, 'heat'],
  [/drain|\bdrn\b/, ArrowLineDown, 'drain'],
  [/heat ?rin|h\.t\. rinse|heat over/, Fire, 'heat'],
  [/cool.*rinse/, Snowflake, 'rinse'],
  [/overflow/, Waves, 'rinse'],
  [/rins.*intelligent/, Sparkle, 'rinse'],
  [/rins.*(interval|cycle)/, ArrowsClockwise, 'rinse'],
  [/(conductivity|turbid)/, Eyedropper, 'rinse'],
  [/rins|spray|spary/, Shower, 'rinse'],
  [/clean/, Broom, 'rinse'],

  // Aduk, sirkulasi, pindah tangki
  [/mix|stirrer/, Spiral, 'motion'],
  [/circulate/, ArrowsCounterClockwise, 'motion'],
  [/return/, ArrowBendUpLeft, 'water'],
  [/->|<->|transfer/, ArrowsLeftRight, 'water'],

  // Isi dan level
  [/fill-heat/, ThermometerHot, 'heat'],
  [/memo|save level|keeped level/, BookmarkSimple, 'water'],
  [/fill.*level|fill.*percent/, Waves, 'water'],
  [/fill|qty|quantity/, Drop, 'water'],

  // Suhu dan waktu
  [/cool/, Snowflake, 'water'],
  [/heating/, ThermometerHot, 'heat'],
  [/temp/, ThermometerSimple, 'heat'],
  [/run ?time/, Timer, 'control'],

  // Gerak
  [/pressur/, Gauge, 'motion'],
  [/blower/, Wind, 'motion'],
  [/reel|winch|material flow|cycle/, ArrowsClockwise, 'motion'],
  [/pump/, Fan, 'motion']
];

// Versi "fill" ikon ini berupa kotak, jadi di dalam kotak warna dipakai versi garis.
const LINE_ICONS = new Set([
  ArrowBendUpLeft, ArrowLineDown, ArrowsClockwise, ArrowsCounterClockwise, ArrowsLeftRight, Minus,
  Shower, Snowflake, Spiral, TrayArrowDown, TrayArrowUp, Waves, Wind
]);

export function getFunctionIconMeta(funcId, funcDef = null) {
  const name = (funcDef?.name || funcDef?.name_local || `Fungsi #${funcId}`).replace(/\s+/g, ' ').trim();
  const key = name.toLowerCase();
  const rule = RULES.find(([pattern]) => pattern.test(key));
  const group = FUNCTION_GROUPS[rule ? rule[2] : 'control'];
  return {
    icon: rule ? rule[1] : Cube,
    weight: LINE_ICONS.has(rule?.[1]) ? 'bold' : 'fill',
    tile: rule?.[3] || group.tile,
    text: group.text,
    group: group.label,
    known: Boolean(rule),
    name
  };
}

const ROW_ICONS = [
  [/main/, Waves],
  [/ph control/, Eyedropper],
  [/pressure/, Gauge],
  [/pump/, Fan],
  [/winch|material flow|speed/, ArrowsClockwise],
  [/clean|washing/, Shower],
  [/preheat/, ThermometerHot],
  [/addition|at\d/, Flask],
  [/stock/, Cylinder],
  [/level/, Drop],
  [/data/, ClipboardText]
];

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
  if ([702, 707, 678, 679].includes(fId) && /^fill/i.test(funcDef?.name || '')) {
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

  return ordered.map((id) => {
    const res = resourcesMap[String(id)] || {};
    const isMain = id === 1;
    const name = res.name || (isMain ? 'Main tank' : `Slot ${id}`);
    const icon = ROW_ICONS.find(([pattern]) => pattern.test(name.toLowerCase()))?.[1] || Cube;
    return {
      id,
      name,
      shortName: name.charAt(0).toUpperCase() + name.slice(1),
      isMain,
      roleLabel: isMain ? 'Program utama' : 'Sub program',
      icon
    };
  });
}
