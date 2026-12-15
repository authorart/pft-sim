/**
 * Physiological curve model.
 *
 * The lung is modelled as parallel compartments emptying through the airways:
 *   peak compartment  (gas in central airways downstream of the EPP) — sharp initial PEF spire
 *   fast compartment  (well-ventilated parenchymal units) — rate constant kFast
 *   slow compartment  (diseased, long time-constant units) — rate constant kSlow
 *
 * Normal parenchymal emptying uses a mildly convex volume-conductance exponent (u^0.90),
 * yielding a near-linear to slightly convex descending limb and finite emptying to RV.
 * Heterogeneous obstruction adds slow compartments (smooth concavity in asthma), while
 * loss of elastic recoil + dynamic airway compression (EPP migration) attenuates parenchymal
 * flow as lung volume falls, creating the classic emphysematous "dog-leg" collapse.
 *
 * Effort-dependent muscle activation ramps over ~60–90 ms (longer when effort or muscle drive
 * is reduced), so PEF is effort-dependent while the descending limb is effort-independent.
 * Upper-airway obstruction applies smooth flow ceilings (plateaus).
 */
import { reference } from './reference.js';
import { presetById } from './presets.js';

const DT = 0.001; // integration step (s)
const SAMPLE_EVERY = 10; // record every 10 ms
const PLATEAU_VOLUME = 0.025; // L in the last 1 s (ATS/ERS 2019 EOFE)
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// Central airway "peak" compartment (downstream of choke point) + mildly tapered parenchymal conductance.
const PEAK_W = 0.095;
const PEAK_K = 4.35;
const NORMAL_EXP_P = 1.06; // linear-to-gentle RV taper so PEF, FEF50, FEF25-75 & FEF75 match GLI
const BASE_RISE_TAU = 0.046; // s — physiological blast rise (~60–85 ms to PEF, ~10–14% FVC)
const basisCache = new Map();

/** Smooth minimum used for flow ceilings and drive blending so transitions have realistic shoulders. */
function softCap(flow, cap, n = 10) {
  if (cap == null || flow <= 0) return flow;
  return (flow * cap) / Math.pow(Math.pow(flow, n) + Math.pow(cap, n), 1 / n);
}

/** Build a strictly self-consistent set of static lung volumes & capacities. */
function computeVolumes({ tlc, vc, baseFrcFrac, frcShift = 0, baseTv = 0.5 }) {
  const safeVc = Math.max(0.4, vc);
  const safeTlc = Math.max(safeVc + 0.45, tlc);
  const rv = safeTlc - safeVc;
  const tv = clamp(baseTv, 0.25, Math.min(0.65, 0.35 * safeVc));
  const targetFrc = safeTlc * clamp(baseFrcFrac + frcShift, 0.28, 0.8);
  const minFrc = rv + Math.max(0.18, 0.08 * safeVc);
  const maxFrc = safeTlc - tv - Math.max(0.25, 0.12 * safeVc);
  const frc = clamp(targetFrc, minFrc, Math.max(minFrc, maxFrc));
  const erv = Math.max(0.1, frc - rv);
  const ic = Math.max(tv + 0.1, safeTlc - frc);
  const irv = Math.max(0.1, ic - tv);
  return {
    tv,
    irv,
    erv,
    rv,
    ic,
    frc,
    vc: safeVc,
    tlc: safeTlc,
    rvTlc: rv / safeTlc,
    icTlc: ic / safeTlc,
  };
}

/** Fast deterministic simulation of the normal lung to calibrate k0 and achieved normal PEF. */
function normalCheck(fvc, k0) {
  const dt = 0.005;
  const vPeak0 = PEAK_W * fvc;
  const vMain0 = (1 - PEAK_W) * fvc;
  let vPeak = vPeak0;
  let vMain = vMain0;
  let V = 0;
  let pef = 0;
  let tPeak = 0;
  let vPeakAt = 0;
  let prevF = 0;
  const vHist = [0];
  const kPeak = PEAK_K * k0;
  for (let step = 1; step <= 230; step++) {
    const t = step * dt;
    const uMain = vMain0 > 0 ? clamp(vMain / vMain0, 0, 1) : 0;
    const fPeak = kPeak * vPeak;
    const fMain = uMain > 0 ? k0 * vMain0 * Math.pow(uMain, NORMAL_EXP_P) : 0;
    const env = fPeak + fMain;
    const act = 1 - Math.exp(-Math.pow(t / BASE_RISE_TAU, 1.5));
    const f = env * act;
    if (env > 0) {
      vPeak = Math.max(0, vPeak - f * dt * (fPeak / env));
      vMain = Math.max(0, vMain - f * dt * (fMain / env));
    }
    V += 0.5 * (prevF + f) * dt;
    prevF = f;
    vHist.push(V);
    if (f > pef) {
      pef = f;
      tPeak = t;
      vPeakAt = V;
    }
  }
  const t0 = pef > 0 ? tPeak - vPeakAt / pef : 0;
  const targetIdx = clamp((t0 + 1) / dt, 0, vHist.length - 1);
  const i0 = Math.floor(targetIdx);
  const frac = targetIdx - i0;
  const vAt1 = vHist[i0] + frac * ((vHist[i0 + 1] ?? vHist[i0]) - vHist[i0]);
  return { ratio: vAt1 / fvc, pef };
}

/** Predicted values the model needs (GLI-2012 or GLI Global drives the curve shape). */
export function predictedBasis(subject, refSet = 'gli2012') {
  const key = `${subject.age}|${subject.sex}|${subject.heightCm}|${subject.ethnicity ?? 0}|${refSet}`;
  if (basisCache.has(key)) return basisCache.get(key);

  const fvcRef = reference('FVC', subject, refSet) ?? reference('FVC', subject, 'gli2012');
  const ratioRef = reference('FEV1FVC', subject, refSet) ?? reference('FEV1FVC', subject, 'gli2012');
  const fvc = fvcRef.pred;
  const ratio = ratioRef.pred;

  // Solve normal rate constant k0 so the simulated normal lung reproduces predicted FEV1/FVC.
  let lo = 0.2;
  let hi = 6;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (normalCheck(fvc, mid).ratio < ratio) lo = mid;
    else hi = mid;
  }
  const k0 = (lo + hi) / 2;
  const { pef } = normalCheck(fvc, k0);

  // Illustrative static lung volumes (not GLI): RV/TLC & FRC/TLC rise gradually with age.
  const rvTlc = clamp(0.21 + 0.0032 * (subject.age - 20), 0.18, 0.4);
  const tlc = fvc / (1 - rvTlc);
  const baseFrcFrac = clamp(0.46 + 0.0018 * (subject.age - 20), 0.42, 0.58);
  const baseTv = clamp(0.085 * tlc, 0.35, 0.55);
  const volumes = computeVolumes({ tlc, vc: fvc, baseFrcFrac, frcShift: 0, baseTv });

  const result = {
    fvc,
    ratio,
    k0,
    pef,
    tlc: volumes.tlc,
    rv: volumes.rv,
    frc: volumes.frc,
    baseFrcFrac,
    baseTv,
    volumes,
    refSet,
  };
  if (basisCache.size > 200) basisCache.clear();
  basisCache.set(key, result);
  return result;
}

/**
 * Convert slider settings + Preset hidden parameters into lung mechanics.
 * @param subject   Subject
 * @param settings  { presetId, effort (0–100), raw (≥0.5), est (0.3–3), and optional overrides:
 *                    hetero, collapse, vcScale, muscle, expCap, inspCap, reversibility }
 * @param opts      { bd = false, refSet = 'gli2012' }
 */
export function buildMechanics(subject, settings, { bd = false, refSet = 'gli2012' } = {}) {
  const preset = presetById(settings.presetId);
  const h = preset.hidden;
  const basis = predictedBasis(subject, refSet);
  const effort = clamp(settings.effort / 100, 0.2, 1);

  const pick = (key, fallback) => (settings[key] !== undefined ? settings[key] : fallback);
  const reversibility = clamp(pick('reversibility', h.reversibility ?? 0), 0, 1);
  let raw = settings.raw;
  let hetero = clamp(pick('hetero', h.hetero ?? 0), 0, 0.8);
  let collapse = clamp(pick('collapse', h.collapse ?? 0), 0, 1);
  const vcScale = clamp(pick('vcScale', h.vcScale ?? 1), 0.3, 1.3);
  const muscle = clamp(pick('muscle', h.muscle ?? 1), 0.25, 1.2);
  const expCapFrac = pick('expCap', h.expCap ?? null);
  const inspCapFrac = pick('inspCap', h.inspCap ?? null);
  const inspFactor = h.inspFactor ?? 1;

  if (bd) {
    // Bronchodilator relieves reversible airway narrowing and heterogeneity; normal airways dilate mildly (~2–3% FEV1).
    const excessRaw = Math.max(0, raw - 1);
    raw = raw - excessRaw * reversibility - 0.14 * reversibility * (excessRaw < 0.1 ? 1 : 0.35);
    hetero *= 1 - reversibility * 0.8;
    collapse *= 1 - reversibility * 0.35;
  }
  raw = Math.max(0.5, raw);
  const est = clamp(settings.est, 0.3, 3);
  const lowRecoil = Math.max(0, 1 - est);
  const highRecoil = Math.max(0, est - 1);

  // Vital capacity: stiff lungs shrink it; loss of recoil & airway closure trap gas (RV ↑).
  const recoilVc = est >= 1 ? Math.pow(est, -0.72) : 1 - 0.42 * lowRecoil;
  const trapVc = 1 - 0.065 * Math.max(0, raw - 1) - 0.08 * hetero;
  const inspEffort = 0.84 + 0.16 * effort; // submaximal inspiration when effort is low
  const vc = Math.max(0.4, basis.fvc * vcScale * recoilVc * Math.max(0.55, trapVc) * inspEffort);

  // Static lung volumes:
  // - Parenchymal restriction (high Est): TLC and RV fall roughly in proportion.
  // - Emphysema / obstruction (low Est, high Raw): hyperinflation (TLC ↑) + gas trapping (RV ↑↑, FRC ↑, IC ↓).
  // - Neuromuscular / chest wall: reduced VC & TLC with preserved/slightly elevated RV (rvScale ≈ 1.05–1.10).
  // - Obesity: preserved TLC & RV with markedly reduced FRC & ERV (frcShift < 0).
  const estTlcFactor = est < 1 ? 1 + 0.36 * lowRecoil : Math.pow(est, -0.58);
  const rawTlcFactor = 1 + 0.03 * Math.max(0, raw - 1);
  let tlc;
  if (h.rvScale != null && settings.vcScale === undefined && Math.abs(est - preset.sliders.est) < 0.05) {
    // Explicit RV-anchored profile (IPF, neuromuscular, obesity) keeps RV faithful across subjects/ages.
    const rvTarget = basis.rv * h.rvScale;
    tlc = vc + rvTarget;
  } else {
    tlc = basis.tlc * (h.tlcScale ?? 1) * estTlcFactor * rawTlcFactor;
    // Prevent stiff-lung slider edits from inflating RV above predicted RV.
    if (highRecoil > 0.25 && vcScale >= 0.9) {
      const maxStiffRv = basis.rv * Math.pow(est, -0.45);
      tlc = Math.min(tlc, vc + maxStiffRv);
    }
  }
  const dynamicFrcShift =
    (h.frcShift ?? 0) +
    0.16 * lowRecoil +
    0.025 * Math.max(0, raw - 1) -
    (bd ? 0.03 * reversibility * (Math.max(0, settings.raw - 1) > 0.3 ? 1 : 0) : 0);
  const volumes = computeVolumes({
    tlc,
    vc,
    baseFrcFrac: basis.baseFrcFrac,
    frcShift: dynamicFrcShift,
    baseTv: basis.baseTv * Math.pow(Math.min(1, vc / basis.fvc), 0.35),
  });

  // Expiratory compartment rate constants: k = elastance / resistance.
  const kBase = (basis.k0 * Math.pow(est, 0.52)) / Math.pow(raw, 0.62);
  const slowFrac = clamp(hetero + 0.07 * Math.max(0, raw - 1) + 0.36 * lowRecoil, 0, 0.78);
  const kFast = kBase * (1 + 0.35 * slowFrac + 0.45 * lowRecoil);
  const kSlow = kBase / (1 + 2.8 * slowFrac + 3.0 * lowRecoil + 1.4 * collapse);
  // Central airway peak compartment: preserved in COPD to create the sharp initial spire before dog-leg collapse.
  const peakW = PEAK_W * (1 + 1.05 * collapse - 0.12 * Math.max(0, slowFrac - collapse));
  const peakK = (PEAK_K * basis.k0 * Math.pow(est, 0.15)) / Math.pow(raw, 0.28) * (1 + 0.35 * collapse);

  // Dynamic intrathoracic airway collapse (EPP migration in emphysema / low recoil).
  const dynCollapse = clamp(collapse + 0.42 * lowRecoil, 0, 1.3);

  // Effort-dependent expiratory muscle drive: above normal envelope peak at 100% effort,
  // becomes flow-limiting when effort or respiratory muscle strength is reduced.
  const dMax = 1.32 * basis.pef;
  const riseTau = BASE_RISE_TAU / Math.pow(effort, 1.45) / Math.pow(muscle, 0.7);

  // Upper-airway ceilings expressed as a fraction of predicted PEF.
  const cap = (frac) => (frac == null ? null : frac * basis.pef);

  // Inspiratory flow (PIF ≈ 0.72–0.76 × normal PEF): scales realistically with lung volume, muscle strength,
  // and airway resistance (no dynamic collapse on inspiration, so PIF stays > PEF in COPD while PIF <= PEF in IPF).
  const volPifScale = Math.pow(clamp(vc / basis.fvc, 0.35, 1.15), 0.45);
  const rawPifScale = Math.pow(Math.max(1, raw), -0.25);
  const pif =
    0.66 *
    basis.pef *
    inspFactor *
    volPifScale *
    rawPifScale *
    Math.pow(muscle, 0.7) *
    (0.55 + 0.45 * effort);

  return {
    presetId: preset.id,
    vc: volumes.vc,
    compartments: [
      { kind: 'peak', w: peakW, k: peakK, p: 1.0 },
      { kind: 'fast', w: (1 - peakW) * (1 - slowFrac), k: kFast, p: slowFrac < 0.05 ? NORMAL_EXP_P : 1.02 },
      { kind: 'slow', w: (1 - peakW) * slowFrac, k: kSlow, p: 1.0 },
    ],
    dynCollapse,
    drive: dMax * muscle,
    effort,
    riseTau,
    expCap: cap(expCapFrac),
    inspCap: cap(inspCapFrac),
    pif,
    tlc: volumes.tlc,
    rv: volumes.rv,
    volumes,
    basis,
  };
}

/**
 * Simulate one forced manoeuvre.
 * @param mech  from buildMechanics()
 * @param opt   { vcJitter, kJitter, driveJitter, slowStart, cough, earlyTermination, submaxInspiration,
 *                glotticClosure (true|'early'|'late'), leak, extraBreath, obstructedMouthpiece, submaxEffort,
 *                minBlow, maxTime, rng }
 * @returns raw Trial curves: time series (t, vol, flow), inspiratory limb (with timestamps), events & loopOpen.
 */
export function simulateManoeuvre(mech, opt = {}) {
  const rng = opt.rng;
  const u = (a, b) => (rng ? rng.uniform(a, b) : (a + b) / 2);
  const artefacts = [];

  const submaxEffort = Boolean(opt.submaxEffort);
  if (submaxEffort) artefacts.push('submaxEffort');

  const inspDeficit = opt.submaxInspiration ? u(0.26, 0.48) : 0;
  if (opt.submaxInspiration) artefacts.push('submaxInspiration');

  const effMult = submaxEffort ? u(0.46, 0.56) : 1;
  const vcFull = mech.vc * (1 + (opt.vcJitter ?? 0)) * (submaxEffort ? u(0.84, 0.9) : 1);
  const vcStart = Math.max(0.3, vcFull - inspDeficit);

  const comps = mech.compartments.map((c) => {
    const v0 = c.w * vcStart;
    return { kind: c.kind, k: c.k * (1 + (opt.kJitter ?? 0)), p: c.p, v0, v: v0 };
  });

  let tau = mech.riseTau * (submaxEffort ? u(2.4, 3.2) : 1);
  let hesitation = 0;
  if (opt.slowStart) {
    tau = Math.max(tau, u(0.24, 0.36));
    hesitation = u(0.18, 0.3);
    artefacts.push('slowStart');
  }

  const coughAt = opt.cough ? u(0.28, 0.72) : null;
  if (opt.cough) artefacts.push('cough');

  let glotticAt = null;
  if (opt.glotticClosure) {
    const late = opt.glotticClosure === 'late';
    glotticAt = late ? u(1.25, 2.1) : u(0.45, 0.78);
    artefacts.push('glotticClosure');
  }

  const stopAt = opt.earlyTermination ? u(1.4, 2.5) : null;
  if (opt.earlyTermination) artefacts.push('earlyTermination');

  const leak = Boolean(opt.leak);
  if (leak) artefacts.push('leak');
  const leakFrac = leak ? u(0.18, 0.26) : 0;

  const extraBreathAt = opt.extraBreath ? u(1.3, 2.1) : null;
  if (opt.extraBreath) artefacts.push('extraBreath');
  const extraBreathDur = 0.38;
  const extraBreathVol = opt.extraBreath ? u(0.32, 0.48) : 0;

  const obstructed = Boolean(opt.obstructedMouthpiece);
  if (obstructed) artefacts.push('obstructedMouthpiece');
  const obsCap = obstructed ? mech.basis.pef * u(0.36, 0.44) : null;

  const maxTime = opt.maxTime ?? 15.5;
  const drive = mech.drive * mech.effort * effMult * (1 + (opt.driveJitter ?? 0));

  const t = [0];
  const vol = [0];
  const flow = [0];
  let V = 0;
  let time = 0;
  let step = 0;
  let endTime = maxTime;
  const history = [0]; // V sampled every 10 ms for plateau detection
  const minBlow = opt.minBlow ?? 4.8;
  let plateauAt = null;
  let prevF = 0;
  let extraBreathInjected = false;

  const evalFlow = (curTime) => {
    const vRem = comps.reduce((s, c) => s + c.v, 0);
    const uRem = vcStart > 0 ? clamp(vRem / vcStart, 0, 1) : 0;
    const dynFactor = 1 / (1 + mech.dynCollapse * 4.6 * Math.pow(1 - uRem, 1.25));

    let envPeak = 0;
    let envParen = 0;
    for (const c of comps) {
      if (c.v <= 0 || c.v0 <= 0) continue;
      const u = clamp(c.v / c.v0, 0, 1);
      const cf = c.p === 1 ? c.k * c.v : c.k * c.v0 * Math.pow(u, c.p);
      if (c.kind === 'peak') envPeak += cf;
      else envParen += cf * dynFactor;
    }
    const env = envPeak + envParen;

    let f;
    const base = softCap(env, drive, 8);
    const leakPeak = 1.35;
    if (curTime < hesitation) {
      // Smooth hesitant pre-blast leak rising from 0 to leakPeak with zero discontinuity at hesitation.
      const frac = curTime / hesitation;
      f = Math.min(base, leakPeak * Math.sin(0.5 * Math.PI * frac));
    } else {
      const dtBlast = curTime - hesitation;
      const act = 1 - Math.exp(-Math.pow(dtBlast / tau, 1.5));
      const fStart = hesitation > 0 ? Math.min(base, leakPeak) : 0;
      f = fStart + Math.max(0, base - fStart) * act;
    }

    f = softCap(f, mech.expCap, 10);
    if (obsCap != null) {
      f = softCap(f, obsCap, 14);
      // Slight tongue/teeth flutter across obstructed plateau
      if (f > obsCap * 0.75) f *= 1 - 0.04 * Math.sin(curTime * 55);
    }

    if (coughAt != null) {
      if (curTime > coughAt && curTime < coughAt + 0.055) f *= 0.08;
      else if (curTime >= coughAt + 0.055 && curTime < coughAt + 0.13) f = Math.min(f * 1.85, env * 1.45 + 0.6);
      else if (curTime >= coughAt + 0.15 && curTime < coughAt + 0.2) f *= 0.25;
      else if (curTime >= coughAt + 0.2 && curTime < coughAt + 0.26) f = Math.min(f * 1.45, env * 1.2 + 0.35);
    }

    if (glotticAt != null && curTime >= glotticAt) {
      // Abrupt vertical drop to zero (glottic closure)
      f = curTime < glotticAt + 0.012 ? f * (1 - (curTime - glotticAt) / 0.012) : 0;
    }

    if (stopAt != null && curTime > stopAt) {
      f *= Math.exp(-(curTime - stopAt) / 0.035);
    }

    // Extra breath mid-expiration: brief negative inspiratory dip (partial mouthpiece seal) followed by second expiratory hump inflating FVC.
    if (extraBreathAt != null && curTime >= extraBreathAt && curTime < extraBreathAt + extraBreathDur) {
      const ph = (curTime - extraBreathAt) / extraBreathDur;
      const inspFlow = -((Math.PI * extraBreathVol * 0.3) / (2 * extraBreathDur)) * Math.sin(Math.PI * ph);
      return { f: inspFlow, env, envPeak, envParen, extraInsp: true };
    }

    // Mouthpiece/lip leak: spirometer misses part of the exhaled stream, and volume drifts back slightly late.
    const measuredF = leak ? Math.max(0, f * (1 - leakFrac)) : Math.max(0, f);
    return { f: measuredF, lungF: Math.max(0, f), env, envPeak, envParen, extraInsp: false };
  };

  while (time < maxTime) {
    time += DT;
    step++;

    // Refill fast compartment once when extra breath finishes so a realistic second expiratory hump follows.
    if (extraBreathAt != null && !extraBreathInjected && time >= extraBreathAt + extraBreathDur) {
      extraBreathInjected = true;
      const fastComp = comps.find((c) => c.kind === 'fast') ?? comps[0];
      if (fastComp) fastComp.v += extraBreathVol;
    }

    const res = evalFlow(time);
    const f = res.f;
    const lungF = res.lungF ?? f;

    if (!res.extraInsp && res.env > 0 && lungF > 0) {
      const vRem = comps.reduce((s, c) => s + c.v, 0);
      const uRem = vcStart > 0 ? clamp(vRem / vcStart, 0, 1) : 0;
      const dynFactor = 1 / (1 + mech.dynCollapse * 4.6 * Math.pow(1 - uRem, 1.25));
      for (const c of comps) {
        if (c.v <= 0 || c.v0 <= 0) continue;
        const u = clamp(c.v / c.v0, 0, 1);
        const cf = (c.p === 1 ? c.k * c.v : c.k * c.v0 * Math.pow(u, c.p)) * (c.kind === 'peak' ? 1 : dynFactor);
        c.v = Math.max(0, c.v - lungF * DT * (cf / res.env));
      }
    }

    // Trapezoidal integration guarantees V(t) = ∫ Flow(t) dt accurately.
    V += 0.5 * (prevF + f) * DT;
    prevF = f;

    if (step % SAMPLE_EVERY === 0) {
      t.push(+time.toFixed(3));
      vol.push(V);
      flow.push(f);
      history.push(V);

      if (glotticAt != null && time >= glotticAt + 0.45) {
        endTime = time;
        break;
      }
      if (stopAt != null && time > stopAt + 0.25) {
        endTime = time;
        break;
      }
      // Coached subject keeps blowing until EOFE plateau (< 25 mL over the last 1 s) is held, or maxTime.
      const allowPlateau =
        stopAt == null &&
        glotticAt == null &&
        (extraBreathAt == null || time > extraBreathAt + extraBreathDur + 1.5);
      if (allowPlateau && plateauAt == null && time >= minBlow && history.length > 100) {
        const dv = V - history[history.length - 101];
        if (dv < PLATEAU_VOLUME * 0.8) plateauAt = time;
      }
      if (plateauAt != null && time >= plateauAt + 0.4) {
        endTime = time;
        break;
      }
    }
  }
  if (time >= maxTime) endTime = time;

  // Maximal inspiration from end-expiration back to TLC (or short of TLC if leaking).
  const fvcRaw = Math.max(0.05, vol[vol.length - 1]);
  const leakShortfall = leak ? clamp(fvcRaw * u(0.14, 0.22), 0.3, 0.7) : 0;
  const fivc = Math.max(0.1, fvcRaw + inspDeficit - leakShortfall);
  const inspPifScale = submaxEffort ? effMult * 1.15 : 1;
  const insp = inspiratoryLimb(
    { ...mech, pif: mech.pif * inspPifScale },
    fvcRaw,
    fivc,
    120,
    endTime,
  );
  const loopOpen = Boolean(opt.submaxInspiration || leak);

  return {
    t,
    vol,
    flow,
    endTime,
    artefacts,
    insp,
    inspDeficit,
    events: {
      coughAt,
      glotticAt,
      stopAt,
      extraBreathAt,
    },
    loopOpen,
    tlc: mech.tlc,
    rv: mech.rv,
  };
}

/**
 * Rounded inspiratory limb (PIF ≈ 0.72–0.76 × normal PEF), optionally capped for UAO,
 * with physically consistent timestamps integrated via dt = dV / |Flow|.
 */
export function inspiratoryLimb(mech, startVolume, fivc, n = 120, startTime = 0) {
  const vol = [];
  const flow = [];
  const t = [startTime];
  const dv = fivc / n;
  let curT = startTime;

  for (let i = 0; i <= n; i++) {
    const x = i / n;
    const s = Math.sin(Math.PI * x);
    // Smooth, rounded slightly asymmetric semicircle (peaks gently around ~48% of FIVC).
    const skew = 1 + 0.06 * Math.sin(2 * Math.PI * x);
    let f = mech.pif * Math.pow(Math.max(0, s), 0.8) * skew;
    f = softCap(f, mech.inspCap, 10);
    vol.push(startVolume - fivc * x);
    flow.push(-f);
    if (i > 0) {
      const fMid = Math.max(0.35, 0.5 * (-flow[i - 1] + f));
      curT += dv / fMid;
      t.push(+curT.toFixed(3));
    }
  }
  return { t, vol, flow, fivc, pif: Math.max(...flow.map((f) => -f)) };
}

/** Noise-free predicted normal loop for the overlay (honors refSet). */
export function predictedLoop(subject, refSet = 'gli2012') {
  const mech = buildMechanics(subject, { presetId: 'normal', effort: 100, raw: 1, est: 1 }, { refSet });
  return simulateManoeuvre(mech, {});
}
