import React, { useMemo } from 'react';
import ReactApexChart from 'react-apexcharts';
import { useTheme } from '../../context/ThemeContext';
import { formatClock } from '../../utils/batchTrend';

/** Seri yang bisa ditampilkan. axis = kelompok sumbu Y. */
export const TREND_SERIES = [
  { key: 'pv', label: 'Suhu', unit: '°C', axis: 'temp', color: '#0071E3' },
  { key: 'sp', label: 'Setpoint', unit: '°C', axis: 'temp', color: '#8E8E93', dash: 5 },
  { key: 't2', label: 'Suhu T2', unit: '°C', axis: 'temp', color: '#7CB8F2' },
  { key: 'pump', label: 'Pompa', unit: '%', axis: 'pump', color: '#7C69D3' },
  { key: 'reel', label: 'Kain', unit: 'm/min', axis: 'reel', color: '#22A3AE' },
  { key: 'pressure', label: 'Tekanan', unit: 'bar', axis: 'pressure', color: '#5644A6' },
  { key: 'level', label: 'Level', unit: '%', axis: 'pump', color: '#5AC8FA' },
];

/**
 * Tren satu batch. `data` = { t: [ms], pv: [], sp: [], ... }, `stepOf(ms)` memberi nomor langkah,
 * `range` = [from, to] untuk memperbesar satu langkah, `highlight` = [from, to] yang diberi latar.
 */
const BatchTrendChart = ({ data, visible, stepOf, range, highlight, height = 340 }) => {
  const { theme } = useTheme();
  const dark = theme === 'dark';
  const shown = TREND_SERIES.filter((s) => visible.includes(s.key) && data[s.key]?.some((v) => v != null));

  const series = useMemo(
    () => shown.map((s) => ({ name: s.label, data: data.t.map((t, i) => [t, data[s.key][i]]) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, shown.map((s) => s.key).join()]
  );

  const options = useMemo(() => {
    const muted = dark ? '#A1A1A6' : '#6E6E73';
    // Rentang pendek (satu langkah) butuh detik agar label sumbu tidak kembar
    const span = (range ? range[1] - range[0] : data.t[data.t.length - 1] - data.t[0]) || 0;
    const seconds = span < 20 * 60 * 1000;
    const axes = [];
    const yaxis = shown.map((s) => {
      const first = !axes.includes(s.axis);
      if (first) axes.push(s.axis);
      return {
        seriesName: shown.find((x) => x.axis === s.axis).label,
        show: first,
        opposite: s.axis !== 'temp' && axes.indexOf(s.axis) > 0,
        min: s.axis === 'temp' ? 0 : undefined,
        forceNiceScale: true,
        decimalsInFloat: 0,
        labels: { style: { colors: muted, fontSize: '11px' }, formatter: (v) => (v == null ? '' : `${Math.round(v)}`) },
        title: first ? { text: s.unit, style: { color: muted, fontSize: '11px', fontWeight: 400 } } : undefined,
      };
    });
    return {
      chart: {
        type: 'line',
        background: 'transparent',
        fontFamily: "'Inter Variable', Inter, system-ui, sans-serif",
        animations: { enabled: false },
        toolbar: { show: true, tools: { download: true, selection: false, zoom: true, zoomin: true, zoomout: true, pan: true, reset: true } },
        zoom: { enabled: true, type: 'x' },
      },
      theme: { mode: dark ? 'dark' : 'light' },
      colors: shown.map((s) => s.color),
      stroke: { width: shown.map((s) => (s.key === 'pv' ? 2 : 1.5)), dashArray: shown.map((s) => s.dash || 0), curve: 'straight' },
      dataLabels: { enabled: false },
      markers: { size: 0, hover: { size: 4 } },
      legend: { show: false },
      grid: { borderColor: dark ? '#333336' : '#E5E5EA', strokeDashArray: 3, padding: { left: 8, right: 8 } },
      xaxis: {
        type: 'datetime',
        min: range?.[0],
        max: range?.[1],
        labels: { datetimeUTC: false, style: { colors: muted, fontSize: '11px' }, formatter: (_, t) => formatClock(t, seconds) },
        axisBorder: { show: false },
        axisTicks: { show: false },
        tooltip: { enabled: false },
      },
      yaxis,
      annotations: highlight
        ? { xaxis: [{ x: highlight[0], x2: highlight[1], fillColor: '#0071E3', opacity: dark ? 0.14 : 0.07, borderColor: 'transparent' }] }
        : {},
      tooltip: {
        shared: true,
        intersect: false,
        theme: dark ? 'dark' : 'light',
        x: { formatter: (t) => `${formatClock(t, true)}${stepOf ? ` · langkah ${stepOf(t) ?? '–'}` : ''}` },
        y: { formatter: (v, { seriesIndex }) => (v == null ? '–' : `${Number(v).toFixed(1)} ${shown[seriesIndex]?.unit || ''}`) },
      },
    };
  }, [data, dark, shown.map((s) => s.key).join(), range?.[0], range?.[1], highlight?.[0], highlight?.[1], stepOf]); // eslint-disable-line react-hooks/exhaustive-deps

  if (shown.length === 0) {
    return <p className="py-16 text-center text-xs text-body dark:text-bodydark">Tidak ada data untuk seri yang dipilih.</p>;
  }
  return <ReactApexChart options={options} series={series} type="line" height={height} />;
};

export default React.memo(BatchTrendChart);
