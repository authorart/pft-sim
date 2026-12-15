/**
 * Derive spirometric indices from a simulated manoeuvre, using ATS/ERS 2019 conventions:
 * time zero by back-extrapolation from the steepest initial point of the volume–time curve.
 */

function interpAt(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] >= x) {
      const f = (x - xs[i - 1]) / (xs[i] - xs[i - 1] || 1);
      return ys[i - 1] + f * (ys[i] - ys[i - 1]);
    }
  }
  return ys[ys.length - 1];
}

/** Time at which exhaled volume first reaches v. */
function timeAtVolume(t, vol, v) {
  for (let i = 1; i < vol.length; i++) {
    if (vol[i] >= v) {
      const f = (v - vol[i - 1]) / (vol[i] - vol[i - 1] || 1);
      return t[i - 1] + f * (t[i] - t[i - 1]);
    }
  }
  return t[t.length - 1];
}

/** Flow when exhaled volume first reaches v. */
function flowAtVolume(vol, flow, v) {
  for (let i = 1; i < vol.length; i++) {
    if (vol[i] >= v) {
      const f = (v - vol[i - 1]) / (vol[i] - vol[i - 1] || 1);
      return flow[i - 1] + f * (flow[i] - flow[i - 1]);
    }
  }
  return 0;
}

/** Inspiratory flow magnitude interpolated at exhaled volume v (insp.vol decreases from startVolume to startVolume - fivc). */
function inspFlowAtVolume(insp, v) {
  const { vol, flow } = insp;
  if (!vol.length) return 0;
  if (v >= vol[0]) return -flow[0];
  for (let i = 1; i < vol.length; i++) {
    if (vol[i] <= v) {
      const denom = vol[i - 1] - vol[i] || 1;
      const frac = (vol[i - 1] - v) / denom;
      return -(flow[i - 1] + frac * (flow[i] - flow[i - 1]));
    }
  }
  return -flow[vol.length - 1];
}

/**
 * Find the initial-blast peak flow index for back-extrapolation.
 * Excludes transient cough spikes (if present) and chooses the earliest sample within 99.5% of peak
 * so flat UAO plateaus anchor t0 at the leading edge rather than mid-plateau.
 */
function findInitialPeak(t, flow, events) {
  const coughAt = events?.coughAt;
  const inCoughSpike = (ti) => coughAt != null && ti >= coughAt + 0.04 && ti <= coughAt + 0.3;

  let maxFlow = -Infinity;
  let iMax = 0;
  for (let i = 1; i < flow.length; i++) {
    if (inCoughSpike(t[i])) continue;
    if (flow[i] > maxFlow) {
      maxFlow = flow[i];
      iMax = i;
    }
  }
  if (!(maxFlow > 0)) {
    for (let i = 1; i < flow.length; i++) {
      if (flow[i] > flow[iMax]) iMax = i;
    }
    maxFlow = flow[iMax];
  }
  // For flat plateaus (UAO / obstructed mouthpiece), pick the earliest point within 99.5% of maxFlow.
  const thresh = maxFlow * 0.995;
  for (let i = 1; i <= iMax; i++) {
    if (!inCoughSpike(t[i]) && flow[i] >= thresh) return i;
  }
  return iMax;
}

export function measure(m) {
  const { t, vol, flow } = m;
  const iPeak = findInitialPeak(t, flow, m.events);
  const pef = Math.max(1e-6, flow[iPeak]);
  const vPef = vol[iPeak];
  const t0 = t[iPeak] - vPef / pef; // back-extrapolated time zero
  const bev = Math.max(0, interpAt(t, vol, Math.max(0, t0)));

  const endT = m.endTime;
  const fvc = Math.max(1e-6, vol[vol.length - 1]);
  const fev1 = interpAt(t, vol, t0 + 1);
  const fet = Math.max(0, endT - t0);

  // Volume exhaled in the last 1 s of expiration (ATS/ERS 2019 EOFE plateau criterion: < 25 mL over >= 1 s).
  const lastSecondVolume = Math.max(0, fvc - interpAt(t, vol, Math.max(0, endT - 1)));
  const hasAbruptCutoff = Boolean(m.artefacts?.includes('earlyTermination') || m.artefacts?.includes('glotticClosure'));
  const eofeMet = !hasAbruptCutoff && (lastSecondVolume < 0.025 || fet >= 15);

  const fev3 = t0 + 3 <= endT ? interpAt(t, vol, t0 + 3) : eofeMet ? fvc : null;
  const fev6 = t0 + 6 <= endT ? interpAt(t, vol, t0 + 6) : eofeMet ? fvc : null;

  const t25 = timeAtVolume(t, vol, 0.25 * fvc);
  const t75 = timeAtVolume(t, vol, 0.75 * fvc);
  const fef2575 = (0.5 * fvc) / Math.max(0.01, t75 - t25);

  // Shape metrics for upper-airway obstruction: share of the limb spent near its peak (a plateau).
  let nearPeak = 0;
  let span = 0;
  for (let i = 1; i < vol.length && vol[i] <= 0.65 * fvc; i++) {
    const dv = Math.max(0, vol[i] - vol[i - 1]);
    span += dv;
    if (flow[i] >= 0.9 * pef) nearPeak += dv;
  }
  const insp = m.insp;
  const pif = insp.pif;
  let inspNear = 0;
  for (let i = 1; i < insp.vol.length; i++) {
    if (-insp.flow[i] >= 0.9 * pif) inspNear += Math.max(0, insp.vol[i - 1] - insp.vol[i]);
  }
  // Interpolate FIF50 at 50% of FIVC (equals 50% of FVC when loop closes).
  const midInspVol = insp.vol[0] - 0.5 * insp.fivc;
  const fif50 = Math.max(1e-6, inspFlowAtVolume(insp, midInspVol));
  const fef50 = flowAtVolume(vol, flow, 0.5 * fvc);
  const fef50Fif50 = fef50 / fif50;

  return {
    FEV1: fev1,
    FVC: fvc,
    FEV1FVC: fev1 / fvc,
    FEV3: fev3,
    FEV3FVC: fev3 != null ? fev3 / fvc : null,
    FEV6: fev6,
    PEF: pef,
    FEF25: flowAtVolume(vol, flow, 0.25 * fvc),
    FEF50: fef50,
    FEF75: flowAtVolume(vol, flow, 0.75 * fvc),
    FEF2575: fef2575,
    FIVC: insp.fivc,
    PIF: pif,
    FIF50: fif50,
    FEF50FIF50: fef50Fif50,
    FET: fet,
    BEV: bev,
    vPef,
    timeToPef: t[iPeak] - t0,
    expPlateau: span > 0 ? nearPeak / span : 0,
    inspPlateau: insp.fivc > 0 ? inspNear / insp.fivc : 0,
    empey: (fev1 * 1000) / (pef * 60), // FEV1 (mL) / PEF (L/min); > 10 suggests upper-airway obstruction
    lastSecondVolume,
    eofeMet,
    t0,
  };
}
