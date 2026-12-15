/**
 * Chart.js wrappers for the flow–volume loop (FVL) and volume–time (V–T) spirogram.
 * Follows ATS/ERS 2019 display standards:
 *   - Flow–Volume loop locks a true 2:1 physical scale (2 L/s per 1 L volume, square grid cells).
 *   - Volume–Time curve uses 1-second & 1-litre gridlines, expanding smoothly to 15+ s in COPD.
 *   - Tension is 0 (no cubic Bezier overshoot at PEF peaks, UAO plateaus, cough spikes, or cutoffs).
 */
import {
  Chart,
  ScatterController,
  LineElement,
  PointElement,
  LinearScale,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js';
import annotationPlugin from 'chartjs-plugin-annotation';

/**
 * Enforces the ATS/ERS 2019 2:1 Flow:Volume physical scale ratio (2 L/s per 1 L)
 * on every Flow–Volume chart across initial render, data updates, resizes, and print.
 * Also draws subtle Exp (+) / Insp (−) orientation cues on non-compact FVL charts.
 */
export function compute2to1Bounds(base, area) {
  const w = area?.width ?? 0;
  const h = area?.height ?? 0;
  if (w <= 10 || h <= 10) return { ...base };

  const xNeed = Math.max(2, base.xMax - base.xMin);
  const yNeed = Math.max(4, base.yMax - base.yMin);
  // Target: (w / xSpan) === 2 * (h / ySpan)  =>  xSpan / ySpan === w / (2 * h)
  const targetRatio = w / (2 * h);

  let { xMin, xMax, yMin, yMax } = base;
  if (yNeed * targetRatio >= xNeed) {
    const xSpan = yNeed * targetRatio;
    if (base.anchor === 'tlc') {
      xMin = base.xMin;
      xMax = base.xMin + xSpan;
    } else {
      xMin = base.xMin;
      xMax = base.xMin + xSpan;
    }
  } else {
    const ySpan = xNeed / targetRatio;
    const extra = ySpan - yNeed;
    const posFrac = Math.min(0.7, Math.max(0.45, base.yMax / yNeed));
    yMax = base.yMax + extra * posFrac;
    yMin = base.yMin - extra * (1 - posFrac);
  }
  return { xMin, xMax, yMin, yMax };
}

const fvAspectPlugin = {
  id: 'pftFvAspectLock',
  beforeLayout(chart) {
    const base = chart._fvBaseBounds;
    if (!base) return;
    // Use previous chartArea if already measured so 60 fps animation converges on pass 1.
    const area = chart.chartArea;
    if (area && area.width > 10 && area.height > 10) {
      const b = compute2to1Bounds(base, area);
      const sx = chart.options.scales.x;
      const sy = chart.options.scales.y;
      sx.min = b.xMin;
      sx.max = b.xMax;
      sy.min = b.yMin;
      sy.max = b.yMax;
    }
  },
  afterUpdate(chart) {
    const base = chart._fvBaseBounds;
    if (!base) return;
    const area = chart.chartArea;
    if (!area || area.width <= 10 || area.height <= 10) return;

    const b = compute2to1Bounds(base, area);
    const sx = chart.options.scales.x;
    const sy = chart.options.scales.y;
    const diff =
      Math.abs((sx.min ?? 0) - b.xMin) +
      Math.abs((sx.max ?? 0) - b.xMax) +
      Math.abs((sy.min ?? 0) - b.yMin) +
      Math.abs((sy.max ?? 0) - b.yMax);

    const depth = chart._fvLockDepth ?? 0;
    if (diff > 0.03 && depth < 2) {
      sx.min = b.xMin;
      sx.max = b.xMax;
      sy.min = b.yMin;
      sy.max = b.yMax;
      chart._fvLockDepth = depth + 1;
      try {
        chart.update('none');
      } finally {
        chart._fvLockDepth = depth;
      }
    }
  },
  afterDraw(chart) {
    if (chart._pftKind !== 'fv' || chart._pftCompact) return;
    const { ctx, chartArea } = chart;
    if (!chartArea || chartArea.width < 120 || chartArea.height < 120) return;
    ctx.save();
    ctx.font = '600 9.5px Inter, ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(100, 116, 139, 0.75)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText('Exp (+)', chartArea.right - 6, chartArea.top + 5);
    ctx.textBaseline = 'bottom';
    ctx.fillText('Insp (−)', chartArea.right - 6, chartArea.bottom - 5);
    ctx.restore();
  },
};

Chart.register(
  ScatterController,
  LineElement,
  PointElement,
  LinearScale,
  Tooltip,
  Legend,
  Filler,
  annotationPlugin,
  fvAspectPlugin,
);
Chart.defaults.font.family = 'Inter, ui-sans-serif, system-ui, sans-serif';
Chart.defaults.color = '#475569';

export const COLORS = {
  pre: '#4f46e5',
  post: '#059669',
  pred: '#64748b',
  predFill: 'rgba(100, 116, 139, 0.07)',
  faintPre: 'rgba(79, 70, 229, 0.24)',
  faintPost: 'rgba(5, 150, 105, 0.24)',
  unacceptable: 'rgba(225, 29, 72, 0.42)',
  alert: '#e11d48',
  warn: '#d97706',
  grid: '#e2e8f0',
  axis: '#475569',
};

/**
 * Points of a manoeuvre revealed up to manoeuvre time `tShown` (animation).
 * Inspiration starts when expiration ends and uses `curve.insp.t` when available (else ~1.2 s).
 * Never forces a bogus horizontal closing line when the loop is open (e.g. submaximal inspiration or leak).
 */
export function curvePoints(curve, m, tShown = Infinity, { anchor = 'exhaled' } = {}) {
  const fv = [];
  const vt = [];
  const { t, vol, flow } = curve;
  const useTlc = anchor === 'tlc' && Number.isFinite(curve.tlc);
  const toX = (v) => (useTlc ? curve.tlc - v : v);

  for (let i = 0; i < t.length; i++) {
    if (t[i] > tShown) break;
    fv.push({ x: toX(vol[i]), y: flow[i] });
    vt.push({ x: t[i] - m.t0, y: vol[i] });
  }

  if (tShown > curve.endTime && curve.insp?.vol?.length) {
    const inspVol = curve.insp.vol;
    const inspFlow = curve.insp.flow;
    const inspT = curve.insp.t;
    let lastIdx;
    if (inspT && inspT.length === inspVol.length) {
      if (tShown === Infinity) {
        lastIdx = inspVol.length - 1;
      } else {
        // Support either absolute timestamps (starting near endTime) or relative timestamps (starting at 0).
        const tRel = inspT[0] >= curve.endTime * 0.5 && curve.endTime > 0 ? tShown : tShown - curve.endTime;
        lastIdx = 0;
        for (let i = 0; i < inspT.length; i++) {
          if (inspT[i] <= tRel) lastIdx = i;
          else break;
        }
      }
    } else {
      const frac = Math.min(1, (tShown - curve.endTime) / 1.2);
      lastIdx = Math.round(frac * (inspVol.length - 1));
    }
    for (let i = 0; i <= lastIdx; i++) {
      fv.push({ x: toX(inspVol[i]), y: inspFlow[i] });
    }
  }
  return { fv, vt };
}

function baseOptions({ compact = false, kind = 'fv', dpr, legend = !compact, anchor = 'exhaled' } = {}) {
  const opts = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    parsing: false,
    // FVL loops reverse X on the inspiratory limb (non-monotonic), so normalized MUST be false on FVL.
    normalized: kind === 'vt',
    plugins: {
      legend: {
        display: legend,
        position: 'bottom',
        labels: {
          boxWidth: 14,
          boxHeight: 2,
          padding: 10,
          font: { size: 11 },
          filter: (item, data) => {
            const ds = data.datasets[item.datasetIndex];
            return !!item.text && !ds?.hideLegend;
          },
        },
      },
      tooltip: {
        enabled: !compact,
        mode: 'nearest',
        intersect: false,
        callbacks: {
          label: (ctx) => {
            const x = ctx.parsed.x;
            const y = ctx.parsed.y;
            const tag = ctx.raw?._tag;
            const prefix = tag && ctx.dataset.label === 'Predicted landmarks'
              ? `Predicted ${tag}`
              : `${ctx.dataset.label}${tag ? ` (${tag})` : ''}`;
            if (kind === 'fv') {
              const volLbl = ctx.chart?._pftAnchor === 'tlc' ? 'Lung vol' : 'Vol';
              const sign = y > 0.005 ? '+' : y < -0.005 ? '−' : '';
              return `${prefix}: ${volLbl} ${x.toFixed(2)} L · Flow ${sign}${Math.abs(y).toFixed(2)} L/s`;
            }
            return `${prefix}: t = ${x.toFixed(2)} s · Vol ${y.toFixed(2)} L`;
          },
        },
      },
      annotation: { annotations: {} },
    },
    elements: { point: { radius: 0, hitRadius: 5 }, line: { tension: 0 } },
  };
  if (dpr != null) opts.devicePixelRatio = dpr;
  return opts;
}

function axis(title, compact, extra = {}) {
  const { ticks: extraTicks, ...rest } = extra;
  return {
    type: 'linear',
    title: { display: !compact, text: title, color: COLORS.axis, font: { size: 11, weight: '600' } },
    grid: { color: COLORS.grid },
    ticks: {
      color: COLORS.axis,
      includeBounds: false,
      font: { size: compact ? 9 : 11 },
      ...extraTicks,
    },
    ...rest,
  };
}

export function createFvChart(canvas, { compact = false, dpr, anchor = 'exhaled', legend = !compact } = {}) {
  const options = baseOptions({ compact, kind: 'fv', dpr, legend, anchor });
  const isTlc = anchor === 'tlc';
  options.scales = {
    x: axis(isTlc ? 'Lung volume (L)' : 'Volume (L)', compact, {
      min: 0,
      reverse: isTlc,
      ticks: { stepSize: compact ? 2 : 1 },
    }),
    y: axis('Flow (L/s)', compact, {
      ticks: { stepSize: compact ? 4 : 2 },
    }),
  };
  options.plugins.annotation.annotations.zero = {
    type: 'line',
    yMin: 0,
    yMax: 0,
    borderColor: COLORS.axis,
    borderWidth: 1.5,
  };
  const chart = new Chart(canvas, { type: 'scatter', data: { datasets: [] }, options });
  chart._pftKind = 'fv';
  chart._pftCompact = compact;
  chart._pftAnchor = anchor;
  return chart;
}

export function createVtChart(canvas, { compact = false, dpr, legend = !compact } = {}) {
  const options = baseOptions({ compact, kind: 'vt', dpr, legend });
  options.scales = {
    x: axis('Time (s)', compact, {
      min: 0,
      max: 10,
      ticks: { stepSize: compact ? 2 : 1 },
    }),
    y: axis('Volume (L)', compact, {
      min: 0,
      ticks: { stepSize: 1 },
    }),
  };
  const chart = new Chart(canvas, { type: 'scatter', data: { datasets: [] }, options });
  chart._pftKind = 'vt';
  chart._pftCompact = compact;
  return chart;
}

/** Dataset helper. */
export function line(
  label,
  data,
  color,
  { width = 2, dash = [], fill = false, order = 0, hideLegend = false, pointRadius = 0, pointStyle = 'circle', showLine = true } = {},
) {
  const bg = typeof fill === 'string' ? fill : fill ? COLORS.predFill : color;
  return {
    label,
    data,
    borderColor: color,
    backgroundColor: bg,
    borderWidth: width,
    borderDash: dash,
    showLine,
    pointRadius,
    pointStyle,
    fill: fill ? 'origin' : false,
    order,
    hideLegend,
  };
}

/**
 * Hollow predicted reference landmark dots (clinical PFT overlay).
 * - FVL: PEF, FEF25, FEF50, FEF75, FVC
 * - V-T: FEV1 (t = 1 s), FVC (at predicted FET)
 */
export function predictedDots(
  predCurve,
  predM,
  kind = 'fv',
  { label = 'Predicted landmarks', color = COLORS.pred, hideLegend = true, anchor = 'exhaled', radius = 3.5 } = {},
) {
  if (!predCurve || !predM) return null;
  const pts = [];
  if (kind === 'fv') {
    const useTlc = anchor === 'tlc' && Number.isFinite(predCurve.tlc);
    const toX = (v) => (useTlc ? predCurve.tlc - v : v);
    let vPef = predM.vPef;
    if (!Number.isFinite(vPef) && predCurve.flow?.length) {
      let iPeak = 0;
      for (let i = 1; i < predCurve.flow.length; i++) {
        if (predCurve.flow[i] > predCurve.flow[iPeak]) iPeak = i;
      }
      vPef = predCurve.vol[iPeak];
    }
    if (Number.isFinite(vPef) && Number.isFinite(predM.PEF)) pts.push({ x: toX(vPef), y: predM.PEF, _tag: 'PEF' });
    if (Number.isFinite(predM.FEF25)) pts.push({ x: toX(0.25 * predM.FVC), y: predM.FEF25, _tag: 'FEF₂₅' });
    if (Number.isFinite(predM.FEF50)) pts.push({ x: toX(0.5 * predM.FVC), y: predM.FEF50, _tag: 'FEF₅₀' });
    if (Number.isFinite(predM.FEF75)) pts.push({ x: toX(0.75 * predM.FVC), y: predM.FEF75, _tag: 'FEF₇₅' });
    if (Number.isFinite(predM.FVC)) pts.push({ x: toX(predM.FVC), y: 0, _tag: 'FVC' });
  } else {
    if (Number.isFinite(predM.FEV1)) pts.push({ x: 1, y: predM.FEV1, _tag: 'FEV₁' });
    if (Number.isFinite(predM.FVC) && Number.isFinite(predM.FET)) pts.push({ x: predM.FET, y: predM.FVC, _tag: 'FVC' });
  }
  return {
    label,
    data: pts,
    borderColor: color,
    backgroundColor: '#ffffff',
    borderWidth: 1.6,
    showLine: false,
    pointRadius: radius,
    pointHoverRadius: radius + 1.5,
    pointStyle: 'circle',
    order: 8,
    hideLegend,
  };
}

/** Set datasets and fit the axes cleanly (with 2:1 physical scale lock on FVL). */
export function setData(chart, datasets, { kind, annotations = {}, fixed = {}, anchor } = {}) {
  const effectiveKind = kind ?? chart._pftKind ?? 'fv';
  const cleanSets = datasets.filter(Boolean);
  chart.data.datasets = cleanSets;

  let xMax = 0;
  let yMax = 0;
  let yMin = 0;
  let xMin = 0;
  for (const d of cleanSets) {
    for (const p of d.data) {
      if (p.x > xMax) xMax = p.x;
      if (p.x < xMin) xMin = p.x;
      if (p.y > yMax) yMax = p.y;
      if (p.y < yMin) yMin = p.y;
    }
  }

  const sx = chart.options.scales.x;
  const sy = chart.options.scales.y;

  if (effectiveKind === 'fv') {
    const effAnchor = anchor ?? chart._pftAnchor ?? 'exhaled';
    chart._pftAnchor = effAnchor;
    const isTlc = effAnchor === 'tlc';
    sx.reverse = isTlc;
    if (sx.title) sx.title.text = isTlc ? 'Lung volume (L)' : 'Volume (L)';

    const baseXMin = fixed.xMin ?? (isTlc ? 0 : xMin < -0.02 ? Math.floor(xMin * 2) / 2 : 0);
    const baseXMax = fixed.xMax ?? Math.max(isTlc ? 4 : 2, Math.ceil(xMax + 0.4));
    // Even flow limits keep the 2 L/s tick spacing aligned with zero.
    const baseYMax = fixed.yMax ?? Math.max(2, 2 * Math.ceil((yMax + 0.6) / 2));
    const baseYMin = fixed.yMin ?? Math.min(-2, -2 * Math.ceil((-yMin + 0.6) / 2));

    chart._fvBaseBounds = { xMin: baseXMin, xMax: baseXMax, yMin: baseYMin, yMax: baseYMax, anchor: effAnchor };
    const fitted = compute2to1Bounds(chart._fvBaseBounds, chart.chartArea);
    sx.min = fitted.xMin;
    sx.max = fitted.xMax;
    sy.min = fitted.yMin;
    sy.max = fitted.yMax;

    const baseAnnotations = {
      zero: { type: 'line', yMin: 0, yMax: 0, borderColor: COLORS.axis, borderWidth: 1.5 },
    };
    if (!isTlc && baseXMin < -0.02) {
      baseAnnotations.zeroVol = {
        type: 'line',
        xMin: 0,
        xMax: 0,
        borderColor: 'rgba(225, 29, 72, 0.55)',
        borderWidth: 1.2,
        borderDash: [4, 3],
      };
    }
    chart.options.plugins.annotation.annotations = { ...baseAnnotations, ...annotations };
  } else {
    chart._fvBaseBounds = null;
    const vtXMin = fixed.xMin ?? (xMin < -0.05 ? Math.max(-1, Math.floor(xMin * 2) / 2) : 0);
    const vtXMax = fixed.xMax ?? Math.max(10, Math.ceil(xMax + 0.5));
    sx.min = vtXMin;
    sx.max = vtXMax;
    if (sx.ticks) sx.ticks.stepSize = chart._pftCompact ? 2 : vtXMax > 16 ? 2 : 1;
    sy.min = fixed.yMin ?? 0;
    sy.max = fixed.yMax ?? Math.max(2, Math.ceil(yMax + 0.4));

    const baseAnnotations = {};
    if (vtXMin < -0.01) {
      baseAnnotations.tZero = {
        type: 'line',
        xMin: 0,
        xMax: 0,
        borderColor: 'rgba(71, 85, 105, 0.45)',
        borderWidth: 1,
        borderDash: [3, 3],
      };
    }
    chart.options.plugins.annotation.annotations = { ...baseAnnotations, ...annotations };
  }

  chart.update('none');
}

/**
 * Collision-safe FEV1 / FVC / 6s / EOFE markers for the volume–time chart.
 */
export function vtAnnotations(
  m,
  color = COLORS.pre,
  { compact = false, showFev6 = true, showEofe = true, qc = null, events = null } = {},
) {
  if (!m) return {};
  const ann = {};

  // FEV1 vertical marker at t = 1 s (stops neatly at the curve).
  if (Number.isFinite(m.FEV1) && m.FET >= 0.9) {
    ann.fev1Line = {
      type: 'line',
      xMin: 1,
      xMax: 1,
      yMin: 0,
      yMax: m.FEV1,
      borderColor: 'rgba(71, 85, 105, 0.5)',
      borderWidth: 1,
      borderDash: [4, 4],
    };
    ann.fev1Pt = {
      type: 'point',
      xValue: 1,
      yValue: m.FEV1,
      radius: compact ? 3 : 4,
      backgroundColor: color,
      borderColor: '#ffffff',
      borderWidth: 1.5,
    };
    if (!compact) {
      ann.fev1Lbl = {
        type: 'label',
        xValue: 1,
        yValue: m.FEV1,
        xAdjust: 42,
        yAdjust: 14,
        content: `FEV₁ ${m.FEV1.toFixed(2)} L`,
        font: { size: 10.5, weight: '600' },
        color,
        backgroundColor: 'rgba(255,255,255,0.82)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  // Subtle 6-second (FEV6) clinical reference line.
  if (showFev6 && !compact && m.FET >= 5.5) {
    ann.fev6Line = {
      type: 'line',
      xMin: 6,
      xMax: 6,
      borderColor: 'rgba(148, 163, 184, 0.45)',
      borderWidth: 1,
      borderDash: [2, 3],
      label: {
        display: true,
        content: '6s',
        position: 'start',
        yAdjust: -4,
        backgroundColor: 'transparent',
        color: '#94a3b8',
        font: { size: 9.5, weight: '500' },
      },
    };
  }

  // FVC horizontal reference line & collision-safe label.
  if (Number.isFinite(m.FVC) && m.FVC > 0) {
    ann.fvcLine = {
      type: 'line',
      yMin: m.FVC,
      yMax: m.FVC,
      borderColor: 'rgba(71, 85, 105, 0.35)',
      borderWidth: 1,
      borderDash: [2, 3],
    };
    if (!compact) {
      const fvcX = m.FET >= 4 ? Math.min(m.FET - 0.6, Math.max(3.6, m.FET * 0.62)) : Math.max(2.9, m.FET + 0.35);
      ann.fvcLbl = {
        type: 'label',
        xValue: fvcX,
        yValue: m.FVC,
        yAdjust: -11,
        content: `FVC ${m.FVC.toFixed(2)} L`,
        font: { size: 10.5, weight: '600' },
        color,
        backgroundColor: 'rgba(255,255,255,0.82)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  // EOFE plateau failure marker.
  const eofeFailed =
    showEofe &&
    (m.eofeMet === false || (qc && qc.checks?.some((c) => c.id === 'eofe' && !c.ok)));
  if (eofeFailed && Number.isFinite(m.FET) && Number.isFinite(m.FVC)) {
    ann.eofePt = {
      type: 'point',
      xValue: m.FET,
      yValue: m.FVC,
      radius: compact ? 3.5 : 4.5,
      backgroundColor: '#ffffff',
      borderColor: COLORS.alert,
      borderWidth: 2,
    };
    if (!compact) {
      ann.eofeLbl = {
        type: 'label',
        xValue: m.FET,
        yValue: m.FVC,
        xAdjust: 32,
        yAdjust: 12,
        content: 'No plateau',
        font: { size: 10, weight: '600' },
        color: COLORS.alert,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  // Optional manoeuvre event highlights on V-T (glottic closure, extra breath).
  if (events?.glotticAt != null && Number.isFinite(m.t0)) {
    const gx = events.glotticAt - m.t0;
    ann.glotticLine = {
      type: 'line',
      xMin: gx,
      xMax: gx,
      borderColor: 'rgba(225, 29, 72, 0.55)',
      borderWidth: 1.2,
      borderDash: [3, 3],
    };
    if (!compact) {
      ann.glotticLbl = {
        type: 'label',
        xValue: gx,
        yValue: m.FVC * 0.45,
        xAdjust: 42,
        content: 'Glottic closure',
        font: { size: 9.5, weight: '600' },
        color: COLORS.alert,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  if (events?.extraBreathAt != null && Number.isFinite(m.t0)) {
    const ex = events.extraBreathAt - m.t0;
    ann.extraLine = {
      type: 'line',
      xMin: ex,
      xMax: ex,
      borderColor: 'rgba(217, 119, 6, 0.65)',
      borderWidth: 1.2,
      borderDash: [3, 3],
    };
    if (!compact) {
      ann.extraLbl = {
        type: 'label',
        xValue: ex,
        yValue: m.FVC * 0.72,
        xAdjust: 36,
        content: 'Extra breath',
        font: { size: 9.5, weight: '600' },
        color: COLORS.warn,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  return ann;
}

/**
 * Clinical & QC annotations for the flow–volume loop (PEF marker + fault highlights).
 */
export function fvAnnotations(
  m,
  qc = null,
  artefacts = [],
  events = null,
  { color = COLORS.pre, compact = false, anchor = 'exhaled', tlc = null, curve = null } = {},
) {
  if (!m) return {};
  const ann = {};
  const artSet = new Set(artefacts ?? []);
  const useTlc = anchor === 'tlc' && Number.isFinite(tlc ?? curve?.tlc);
  const tlcVal = tlc ?? curve?.tlc;
  const xAt = (v) => (useTlc ? tlcVal - v : v);

  // Locate volume at PEF (prefer measured m.vPef, fallback to curve scan).
  let vPef = m.vPef;
  if (!Number.isFinite(vPef) && curve?.flow?.length) {
    let iPeak = 0;
    for (let i = 1; i < curve.flow.length; i++) {
      if (curve.flow[i] > curve.flow[iPeak]) iPeak = i;
    }
    vPef = curve.vol[iPeak];
  }

  const hasSubmaxEffort = artSet.has('submaxEffort');
  const hasObstrMouth = artSet.has('obstructedMouthpiece');

  if (!compact && Number.isFinite(vPef) && Number.isFinite(m.PEF) && m.PEF > 0) {
    ann.pefPt = {
      type: 'point',
      xValue: xAt(vPef),
      yValue: m.PEF,
      radius: 3.5,
      backgroundColor: color,
      borderColor: '#ffffff',
      borderWidth: 1.5,
    };
    ann.pefLbl = {
      type: 'label',
      xValue: xAt(vPef),
      yValue: m.PEF,
      xAdjust: 26,
      yAdjust: hasSubmaxEffort || hasObstrMouth ? 14 : -10,
      content: `PEF ${m.PEF.toFixed(1)}`,
      font: { size: 10, weight: '600' },
      color,
      backgroundColor: 'rgba(255,255,255,0.82)',
      padding: { x: 3, y: 1 },
    };
  }

  const sampleAtTime = (targetT) => {
    if (!curve?.t?.length || targetT == null) return null;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < curve.t.length; i++) {
      const d = Math.abs(curve.t[i] - targetT);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return { v: curve.vol[best], f: curve.flow[best] };
  };

  // Cough highlight
  if (artSet.has('cough') || events?.coughAt != null) {
    const pt = sampleAtTime(events?.coughAt != null ? events.coughAt + 0.04 : null)
      ?? (Number.isFinite(m.FVC) ? { v: 0.3 * m.FVC, f: m.FEF25 ?? m.PEF * 0.65 } : null);
    if (pt) {
      ann.coughRing = {
        type: 'point',
        xValue: xAt(pt.v),
        yValue: pt.f,
        radius: compact ? 6 : 9,
        backgroundColor: 'rgba(225, 29, 72, 0.14)',
        borderColor: COLORS.alert,
        borderWidth: 1.6,
      };
      if (!compact) {
        ann.coughLbl = {
          type: 'label',
          xValue: xAt(pt.v),
          yValue: pt.f,
          xAdjust: 28,
          yAdjust: -12,
          content: 'Cough',
          font: { size: 10, weight: '600' },
          color: COLORS.alert,
          backgroundColor: 'rgba(255,255,255,0.88)',
          padding: { x: 3, y: 1 },
        };
      }
    }
  }

  // Glottic closure highlight
  const hasGlottic =
    artSet.has('glotticClosure') ||
    artSet.has('glotticClosureEarly') ||
    artSet.has('glotticClosureLate') ||
    events?.glotticAt != null;
  if (hasGlottic) {
    const pt = sampleAtTime(events?.glotticAt) ?? { v: m.FVC, f: 0 };
    ann.glotticPt = {
      type: 'point',
      xValue: xAt(pt.v),
      yValue: Math.max(0, pt.f * 0.5),
      radius: compact ? 4.5 : 6,
      backgroundColor: 'rgba(225, 29, 72, 0.16)',
      borderColor: COLORS.alert,
      borderWidth: 1.8,
    };
    if (!compact) {
      ann.glotticLbl = {
        type: 'label',
        xValue: xAt(pt.v),
        yValue: Math.max(0.6, pt.f * 0.6),
        xAdjust: 38,
        content: 'Glottic closure',
        font: { size: 10, weight: '600' },
        color: COLORS.alert,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  // Early termination highlight (skipped when glottic closure already explains abrupt stop)
  if (!hasGlottic && (artSet.has('earlyTermination') || (qc && qc.checks?.some((c) => c.id === 'eofe' && !c.ok)))) {
    ann.earlyPt = {
      type: 'point',
      xValue: xAt(m.FVC),
      yValue: 0,
      radius: compact ? 4 : 5,
      backgroundColor: '#ffffff',
      borderColor: COLORS.alert,
      borderWidth: 2,
    };
    if (!compact) {
      ann.earlyLbl = {
        type: 'label',
        xValue: xAt(m.FVC),
        yValue: 0.4,
        xAdjust: 30,
        yAdjust: -10,
        content: 'Early stop',
        font: { size: 10, weight: '600' },
        color: COLORS.alert,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  // Submaximal inspiration overhang (FIVC > FVC)
  const fivcExcess = Number.isFinite(m.FIVC) && Number.isFinite(m.FVC) ? m.FIVC - m.FVC : 0;
  if (artSet.has('submaxInspiration') || fivcExcess > Math.max(0.1, 0.05 * m.FVC)) {
    const endX = xAt(m.FVC - m.FIVC);
    ann.submaxPt = {
      type: 'point',
      xValue: endX,
      yValue: 0,
      radius: compact ? 4 : 5,
      backgroundColor: '#ffffff',
      borderColor: COLORS.alert,
      borderWidth: 2,
    };
    if (!compact) {
      ann.submaxLbl = {
        type: 'label',
        xValue: endX,
        yValue: -0.6,
        xAdjust: 22,
        yAdjust: 12,
        content: 'FIVC > FVC',
        font: { size: 10, weight: '600' },
        color: COLORS.alert,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  // Leak (open loop)
  if (artSet.has('leak')) {
    const lastV = curve?.insp?.vol?.length
      ? curve.insp.vol[curve.insp.vol.length - 1]
      : (Number.isFinite(m.FVC) && Number.isFinite(m.FIVC) ? m.FVC - m.FIVC : 0.4);
    ann.leakPt = {
      type: 'point',
      xValue: xAt(lastV),
      yValue: 0,
      radius: compact ? 4 : 5.5,
      backgroundColor: 'rgba(225, 29, 72, 0.16)',
      borderColor: COLORS.alert,
      borderWidth: 1.8,
    };
    if (!compact) {
      ann.leakLbl = {
        type: 'label',
        xValue: xAt(lastV),
        yValue: -0.5,
        xAdjust: 24,
        yAdjust: 12,
        content: 'Open loop (leak)',
        font: { size: 10, weight: '600' },
        color: COLORS.alert,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  // Obstructed mouthpiece ceiling
  if (artSet.has('obstructedMouthpiece') && Number.isFinite(m.PEF)) {
    ann.obstrLine = {
      type: 'line',
      yMin: m.PEF,
      yMax: m.PEF,
      borderColor: 'rgba(217, 119, 6, 0.65)',
      borderWidth: 1.2,
      borderDash: [4, 3],
    };
    if (!compact) {
      ann.obstrLbl = {
        type: 'label',
        xValue: xAt(m.FVC * 0.5),
        yValue: m.PEF,
        yAdjust: -10,
        content: 'Obstructed mouthpiece',
        font: { size: 10, weight: '600' },
        color: COLORS.warn,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  // Submaximal effort (placed cleanly above PEF while pefLbl sits below)
  if (hasSubmaxEffort && !compact && Number.isFinite(vPef) && Number.isFinite(m.PEF)) {
    ann.subEffortLbl = {
      type: 'label',
      xValue: xAt(vPef),
      yValue: m.PEF,
      xAdjust: 38,
      yAdjust: -14,
      content: 'Submaximal effort',
      font: { size: 10, weight: '600' },
      color: COLORS.warn,
      backgroundColor: 'rgba(255,255,255,0.88)',
      padding: { x: 3, y: 1 },
    };
  }

  // Slow start / high BEV
  const bevFailed = artSet.has('slowStart') || (qc && qc.checks?.some((c) => c.id === 'bev' && !c.ok));
  if (!compact && bevFailed && Number.isFinite(m.BEV)) {
    ann.bevBadge = {
      type: 'label',
      xValue: xAt(Math.max(0.15, m.BEV)),
      yValue: Math.max(1, m.PEF * 0.45),
      xAdjust: 36,
      content: `↑BEV ${(m.BEV * 1000).toFixed(0)} mL`,
      font: { size: 10, weight: '600' },
      color: COLORS.warn,
      backgroundColor: 'rgba(255,255,255,0.9)',
      padding: { x: 3, y: 1 },
    };
  }

  // Extra breath highlight
  if ((artSet.has('extraBreath') || events?.extraBreathAt != null) && !compact) {
    const pt = sampleAtTime(events?.extraBreathAt);
    if (pt) {
      ann.extraPt = {
        type: 'point',
        xValue: xAt(pt.v),
        yValue: pt.f,
        radius: 6,
        backgroundColor: 'rgba(217, 119, 6, 0.16)',
        borderColor: COLORS.warn,
        borderWidth: 1.8,
      };
      ann.extraLbl = {
        type: 'label',
        xValue: xAt(pt.v),
        yValue: pt.f,
        xAdjust: 32,
        yAdjust: -12,
        content: 'Extra breath',
        font: { size: 10, weight: '600' },
        color: COLORS.warn,
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: { x: 3, y: 1 },
      };
    }
  }

  return ann;
}
