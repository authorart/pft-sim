import { describe, it, expect } from 'vitest';
import { PRESETS, settingsFromPreset } from '../src/core/presets.js';
import { buildMechanics, simulateManoeuvre, predictedBasis, predictedLoop } from '../src/core/model.js';
import { measure } from '../src/core/measure.js';
import { judgeTrial } from '../src/core/qc.js';
import { compare } from '../src/core/reference.js';
import { detectUao, assessBdr, interpretSession } from '../src/core/interpret.js';
import { createSession, runTrial, setTrialIncluded } from '../src/core/session.js';

const SUBJECTS = [
  { age: 45, sex: 'male', heightCm: 170, ethnicity: 3 },
  { age: 68, sex: 'female', heightCm: 154, ethnicity: 3 },
  { age: 28, sex: 'male', heightCm: 182, ethnicity: 0 },
];

function betaAngle(m) {
  const x0 = 0.5 * m.FVC;
  const y0 = m.FEF50 * 0.5;
  const ax = m.vPef - x0;
  const ay = m.PEF * 0.5 - y0;
  const bx = m.FVC - x0;
  const by = -y0;
  const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by))));
  const deg = (Math.acos(cos) * 180) / Math.PI;
  const cross = ax * by - ay * bx;
  return cross > 0 ? 360 - deg : deg;
}

function concavityPct(m) {
  const lin50 = (m.PEF * (0.5 * m.FVC)) / Math.max(0.05, m.FVC - m.vPef);
  return (1 - m.FEF50 / lin50) * 100;
}

describe('curve & index mathematical consistency', () => {
  const s = SUBJECTS[0];

  for (const preset of PRESETS) {
    it(`${preset.id}: ∫ Flow dt matches V(t) within 15 mL and static volumes obey exact identities`, () => {
      const mech = buildMechanics(s, settingsFromPreset(preset.id));
      const c = simulateManoeuvre(mech, {});
      const m = measure(c);

      let integralV = 0;
      let maxErr = 0;
      for (let i = 1; i < c.t.length; i++) {
        const dt = c.t[i] - c.t[i - 1];
        integralV += 0.5 * (c.flow[i] + c.flow[i - 1]) * dt;
        maxErr = Math.max(maxErr, Math.abs(integralV - c.vol[i]));
      }
      expect(maxErr).toBeLessThanOrEqual(0.015);
      expect(m.FEV3).toBeGreaterThan(m.FEV1);
      expect(m.FEV3).toBeLessThanOrEqual(m.FVC + 1e-6);
      expect(m.FEF50FIF50).toBeCloseTo(m.FEF50 / m.FIF50, 5);
      expect(c.insp.t.length).toBe(c.insp.vol.length);
      for (let i = 1; i < c.insp.t.length; i++) expect(c.insp.t[i]).toBeGreaterThanOrEqual(c.insp.t[i - 1]);

      // Exact lung volume identities: TLC = VC + RV = IC + FRC = IRV + TV + ERV + RV
      const v = mech.volumes;
      expect(v.irv + v.tv + v.erv).toBeCloseTo(v.vc, 9);
      expect(v.tv + v.irv).toBeCloseTo(v.ic, 9);
      expect(v.erv + v.rv).toBeCloseTo(v.frc, 9);
      expect(v.vc + v.rv).toBeCloseTo(v.tlc, 9);
      expect(v.ic + v.frc).toBeCloseTo(v.tlc, 9);
      expect(mech.tlc).toBeCloseTo(v.tlc, 9);
      expect(mech.rv).toBeCloseTo(v.rv, 9);
    });
  }

  it('predictedBasis & predictedLoop honor refSet (GLI-2012 vs GLI Global)', () => {
    const sea = SUBJECTS[0];
    const b12 = predictedBasis(sea, 'gli2012');
    const bGl = predictedBasis(sea, 'gliGlobal');
    expect(bGl.fvc).not.toBeCloseTo(b12.fvc, 2);

    const loopGl = predictedLoop(sea, 'gliGlobal');
    const mGl = measure(loopGl);
    expect(mGl.FVC).toBeCloseTo(bGl.fvc, 2);
    expect(mGl.FEV1FVC).toBeCloseTo(bGl.ratio, 2);
  });

  it('buildMechanics accepts explicit setting overrides (expCap, inspCap, hetero, vcScale, muscle, reversibility)', () => {
    const s0 = SUBJECTS[0];
    const base = buildMechanics(s0, settingsFromPreset('normal'));
    const capped = buildMechanics(s0, { ...settingsFromPreset('normal'), expCap: 0.3, inspCap: 0.3 });
    const mCap = measure(simulateManoeuvre(capped, {}));
    expect(detectUao(mCap)).toBe('fixed');

    const uncapped = buildMechanics(s0, { ...settingsFromPreset('fixedUao'), expCap: null, inspCap: null });
    const mUncap = measure(simulateManoeuvre(uncapped, {}));
    expect(detectUao(mUncap)).toBe('none');

    const weak = buildMechanics(s0, { ...settingsFromPreset('normal'), vcScale: 0.65, muscle: 0.5 });
    expect(weak.vc).toBeLessThan(base.vc * 0.75);
    expect(weak.pif).toBeLessThan(base.pif * 0.7);
  });
});

describe('disease preset physiological & morphological invariants', () => {
  for (const s of SUBJECTS) {
    const tag = `${s.age}${s.sex[0]}-eth${s.ethnicity}`;

    it(`${tag}: normal loop has near-linear descent, physiological PEF timing, PIF/PEF & FEF50/FIF50`, () => {
      const mech = buildMechanics(s, settingsFromPreset('normal'));
      const m = measure(simulateManoeuvre(mech, {}));
      const vPefPct = (m.vPef / m.FVC) * 100;

      expect(compare('FEV1FVC', s, m.FEV1FVC).belowLLN).toBe(false);
      expect(compare('FVC', s, m.FVC).belowLLN).toBe(false);
      expect(concavityPct(m)).toBeLessThan(20);
      expect(betaAngle(m)).toBeGreaterThanOrEqual(165);
      expect(betaAngle(m)).toBeLessThanOrEqual(185);
      expect(vPefPct).toBeGreaterThanOrEqual(9);
      expect(vPefPct).toBeLessThanOrEqual(20);
      expect(m.timeToPef).toBeGreaterThanOrEqual(0.045);
      expect(m.timeToPef).toBeLessThan(0.12);
      expect(m.PIF / m.PEF).toBeGreaterThanOrEqual(0.65);
      expect(m.PIF / m.PEF).toBeLessThanOrEqual(0.8);
      expect(m.FEF50FIF50).toBeGreaterThanOrEqual(0.7);
      expect(m.FEF50FIF50).toBeLessThanOrEqual(1.1);
      expect(mech.volumes.rvTlc).toBeGreaterThanOrEqual(0.2);
      expect(mech.volumes.rvTlc).toBeLessThanOrEqual(0.4);
    });

    it(`${tag}: asthma concavity > normal, positive BDR (2022 & Legacy), post-BD reduces RV`, () => {
      const mNorm = measure(simulateManoeuvre(buildMechanics(s, settingsFromPreset('normal')), {}));
      const mechPre = buildMechanics(s, settingsFromPreset('asthma'), { bd: false });
      const mechPost = buildMechanics(s, settingsFromPreset('asthma'), { bd: true });
      const mPre = measure(simulateManoeuvre(mechPre, {}));
      const mPost = measure(simulateManoeuvre(mechPost, {}));

      expect(compare('FEV1FVC', s, mPre.FEV1FVC).belowLLN).toBe(true);
      expect(concavityPct(mPre) - concavityPct(mNorm)).toBeGreaterThanOrEqual(15);
      expect(betaAngle(mPre)).toBeLessThan(162);
      expect(assessBdr(mPre, mPost, s, 'gli2012', 'ers2022').positive).toBe(true);
      expect(assessBdr(mPre, mPost, s, 'gli2012', 'legacy').positive).toBe(true);
      expect(mechPost.rv).toBeLessThan(mechPre.rv);
      expect(mechPost.volumes.ic).toBeGreaterThan(mechPre.volumes.ic);
    });

    it(`${tag}: COPD shows dog-leg collapse (β < 135°), prolonged FET, hyperinflation & negative BDR`, () => {
      const normMech = buildMechanics(s, settingsFromPreset('normal'));
      const mAsthma = measure(simulateManoeuvre(buildMechanics(s, settingsFromPreset('asthma')), {}));
      const mechPre = buildMechanics(s, settingsFromPreset('copd'), { bd: false });
      const mechPost = buildMechanics(s, settingsFromPreset('copd'), { bd: true });
      const mPre = measure(simulateManoeuvre(mechPre, {}));
      const mPost = measure(simulateManoeuvre(mechPost, {}));

      expect(compare('FEV1', s, mPre.FEV1).z).toBeLessThan(-2.5);
      expect(compare('FEV1FVC', s, mPre.FEV1FVC).belowLLN).toBe(true);
      expect(concavityPct(mPre)).toBeGreaterThan(concavityPct(mAsthma));
      expect(betaAngle(mPre)).toBeLessThan(135);
      expect(mPre.FET).toBeGreaterThanOrEqual(10);
      expect(mechPre.tlc / normMech.tlc).toBeGreaterThan(1.15);
      expect(mechPre.volumes.rvTlc).toBeGreaterThan(0.5);
      expect(mechPre.volumes.icTlc).toBeLessThan(0.35);
      expect(assessBdr(mPre, mPost, s, 'gli2012', 'ers2022').positive).toBe(false);
    });

    it(`${tag}: IPF has witch's hat loop, PIF <= PEF, low TLC and proportionally reduced RV (< normal RV)`, () => {
      const normMech = buildMechanics(s, settingsFromPreset('normal'));
      const mNorm = measure(simulateManoeuvre(normMech, {}));
      const ipfMech = buildMechanics(s, settingsFromPreset('ipf'));
      const mIpf = measure(simulateManoeuvre(ipfMech, {}));

      expect(compare('FVC', s, mIpf.FVC).belowLLN).toBe(true);
      expect(compare('FEV1FVC', s, mIpf.FEV1FVC).belowLLN).toBe(false);
      expect(mIpf.PEF / mIpf.FVC).toBeGreaterThan(mNorm.PEF / mNorm.FVC);
      expect(mIpf.PIF).toBeLessThanOrEqual(mIpf.PEF);
      expect(ipfMech.tlc / normMech.tlc).toBeLessThan(0.8);
      expect(ipfMech.rv).toBeLessThan(normMech.rv);
      expect(ipfMech.volumes.rvTlc).toBeGreaterThanOrEqual(0.25);
      expect(ipfMech.volumes.rvTlc).toBeLessThanOrEqual(0.4);
    });

    it(`${tag}: chestwall/neuromuscular has blunted PEF/PIF and preserved/higher RV/TLC`, () => {
      const normMech = buildMechanics(s, settingsFromPreset('normal'));
      const mNorm = measure(simulateManoeuvre(normMech, {}));
      const cwMech = buildMechanics(s, settingsFromPreset('chestwall'));
      const mCw = measure(simulateManoeuvre(cwMech, {}));

      expect(compare('FVC', s, mCw.FVC).belowLLN).toBe(true);
      expect(compare('FEV1FVC', s, mCw.FEV1FVC).belowLLN).toBe(false);
      expect(mCw.PEF).toBeLessThan(mNorm.PEF * 0.75);
      expect(mCw.PIF).toBeLessThan(mNorm.PIF * 0.75);
      expect(cwMech.volumes.rvTlc).toBeGreaterThanOrEqual(0.38);
      expect(cwMech.volumes.rvTlc).toBeLessThanOrEqual(0.55);
    });

    it(`${tag}: obesity markedly reduces ERV & FRC while preserving TLC, RV & FEV1/FVC`, () => {
      const normMech = buildMechanics(s, settingsFromPreset('normal'));
      const obMech = buildMechanics(s, settingsFromPreset('obesity'));
      const mOb = measure(simulateManoeuvre(obMech, {}));

      expect(compare('FEV1FVC', s, mOb.FEV1FVC).belowLLN).toBe(false);
      expect(obMech.volumes.erv).toBeLessThan(normMech.volumes.erv * 0.6);
      expect(obMech.volumes.frc).toBeLessThan(normMech.volumes.frc * 0.85);
      expect(obMech.tlc / normMech.tlc).toBeGreaterThanOrEqual(0.88);
      expect(obMech.rv / normMech.rv).toBeGreaterThanOrEqual(0.9);
      expect(obMech.volumes.ic).toBeGreaterThan(normMech.volumes.ic);
    });

    it(`${tag}: UAO presets satisfy plateau, FEF50/FIF50, and Empey criteria`, () => {
      const mFix = measure(simulateManoeuvre(buildMechanics(s, settingsFromPreset('fixedUao')), {}));
      expect(detectUao(mFix)).toBe('fixed');
      expect(mFix.expPlateau).toBeGreaterThan(0.45);
      expect(mFix.inspPlateau).toBeGreaterThan(0.6);
      expect(mFix.FEF50FIF50).toBeGreaterThanOrEqual(0.8);
      expect(mFix.FEF50FIF50).toBeLessThanOrEqual(1.25);
      expect(mFix.empey).toBeGreaterThan(10);

      const mVeo = measure(simulateManoeuvre(buildMechanics(s, settingsFromPreset('veo')), {}));
      expect(detectUao(mVeo)).toBe('veo');
      expect(mVeo.inspPlateau).toBeGreaterThan(0.6);
      expect(mVeo.FEF50FIF50).toBeGreaterThan(1.0);

      const mVio = measure(simulateManoeuvre(buildMechanics(s, settingsFromPreset('vio')), {}));
      expect(detectUao(mVio)).toBe('vio');
      expect(mVio.expPlateau).toBeGreaterThan(0.45);
      expect(mVio.FEF50FIF50).toBeLessThanOrEqual(0.38);
      expect(mVio.empey).toBeGreaterThan(10);
    });
  }

  it('low effort on normal lungs does not trigger false-positive UAO', () => {
    const s = SUBJECTS[0];
    for (const effort of [100, 70, 50, 30, 20]) {
      const m = measure(simulateManoeuvre(buildMechanics(s, { presetId: 'normal', effort, raw: 1, est: 1 }), {}));
      expect(detectUao(m)).toBe('none');
    }
  });
});

describe('ATS/ERS 2019 technique errors & QC invariants', () => {
  const s = SUBJECTS[0];
  const mech = buildMechanics(s, settingsFromPreset('normal'));

  it('all 9 artefacts produce exact ATS/ERS 2019 Table 7 grading', () => {
    const cases = [
      ['slowStart', { slowStart: true }, 'unusable', 'unusable'],
      ['cough', { cough: true }, 'unusable', 'acceptable'],
      ['earlyTermination', { earlyTermination: true }, 'acceptable', 'usable'],
      ['submaxInspiration', { submaxInspiration: true }, 'usable', 'usable'],
      ['glotticEarly', { glotticClosure: 'early' }, 'unusable', 'unusable'],
      ['glotticLate', { glotticClosure: 'late' }, 'acceptable', 'usable'],
      ['leak', { leak: true }, 'usable', 'usable'],
      ['extraBreath', { extraBreath: true }, 'acceptable', 'unusable'],
      ['obstructedMouthpiece', { obstructedMouthpiece: true }, 'usable', 'usable'],
      ['submaxEffort', { submaxEffort: true }, 'usable', 'usable'],
    ];

    const goodM = measure(simulateManoeuvre(mech, {}));
    for (const [name, opt, expFev1, expFvc] of cases) {
      const c = simulateManoeuvre(mech, opt);
      const m = measure(c);
      const qc = judgeTrial(m, c.artefacts, null, c.events);
      expect(qc.fev1, `${name} FEV1`).toBe(expFev1);
      expect(qc.fvc, `${name} FVC`).toBe(expFvc);

      if (name === 'earlyTermination' || name === 'glotticEarly' || name === 'glotticLate') {
        expect(m.FEV6, `${name} FEV6`).toBeNull();
      }
      if (name === 'leak' || name === 'submaxInspiration') {
        expect(c.loopOpen, `${name} loopOpen`).toBe(true);
      }
      if (name === 'extraBreath') {
        expect(m.FVC, 'extraBreath inflates FVC').toBeGreaterThan(goodM.FVC + 0.1);
      }
    }
  });

  it('cough spike does not corrupt iPeak/t0/BEV even with slowStart', () => {
    const c = simulateManoeuvre(mech, { cough: true });
    const good = simulateManoeuvre(mech, {});
    const mCough = measure(c);
    const mGood = measure(good);
    expect(mCough.PEF).toBeCloseTo(mGood.PEF, 1);
    expect(mCough.t0).toBeCloseTo(mGood.t0, 2);

    const cBoth = simulateManoeuvre(mech, { slowStart: true, cough: true });
    const mBoth = measure(cBoth);
    expect(mBoth.t0 + mBoth.timeToPef).toBeLessThan(cBoth.events.coughAt + 0.05);
  });

  it('consecutive earlyTermination trials do NOT falsely pass EOFE Criterion 3', () => {
    const sess = createSession(s, settingsFromPreset('normal'), 123);
    const t1 = runTrial(sess, 'pre', { artefacts: ['earlyTermination'] });
    const t2 = runTrial(sess, 'pre', { artefacts: ['earlyTermination'] });
    expect(t1.qc.fvc).toBe('usable');
    expect(t2.qc.fvc).toBe('usable');
  });

  it('runTrial supports forced artefact injection and setTrialIncluded updates phase evaluation', () => {
    const sess = createSession(s, settingsFromPreset('normal'), 42);
    const t1 = runTrial(sess, 'pre', { clean: true });
    const t2 = runTrial(sess, 'pre', { artefacts: { glotticClosure: 'late' } });
    expect(t1.qc.fev1).toBe('acceptable');
    expect(t1.qc.fvc).toBe('acceptable');
    expect(t2.curve.artefacts).toContain('glotticClosure');
    expect(t2.qc.fev1).toBe('acceptable');
    expect(t2.qc.fvc).toBe('usable');
    setTrialIncluded(sess, 'pre', t1.id, false);
    expect(sess.pre.eval.fvcGrade).toBe('U');
  });

  it('interpretSession exposes prism flag when FEV1/FVC >= LLN, FVC >= LLN, and FEV1 < LLN', () => {
    const sess = createSession(s, settingsFromPreset('normal'), 7);
    runTrial(sess, 'pre', { clean: true });
    runTrial(sess, 'pre', { clean: true });
    runTrial(sess, 'pre', { clean: true });
    // Force a synthetic PRISm best: preserved ratio (0.76 >= LLN ~0.72), normal FVC (3.45 >= LLN ~3.26), low FEV1 (2.62 < LLN ~2.69)
    sess.pre.eval.best = { ...sess.pre.eval.best, FVC: 3.45, FEV1: 2.62, FEV1FVC: 2.62 / 3.45 };
    const r = interpretSession(sess, { standard: 'ers2022' });
    expect(r.pattern).toBe('restriction');
    expect(r.prism).toBe(true);
  });

  it('IPF Post-BD never Paradoxically worsens FEV1 when raw < 1 and reversibility = 0', () => {
    for (const subj of SUBJECTS) {
      const pre = measure(simulateManoeuvre(buildMechanics(subj, settingsFromPreset('ipf'), { bd: false }), {}));
      const post = measure(simulateManoeuvre(buildMechanics(subj, settingsFromPreset('ipf'), { bd: true }), {}));
      expect(post.FEV1).toBeCloseTo(pre.FEV1, 5);
      expect(post.FVC).toBeCloseTo(pre.FVC, 5);
    }
  });

  it('slowStart rises smoothly to PEF without a V-notch drop and fails BEV across all subjects', () => {
    for (const subj of SUBJECTS) {
      const m0 = buildMechanics(subj, settingsFromPreset('normal'));
      const c = simulateManoeuvre(m0, { slowStart: true });
      const m = measure(c);
      const qc = judgeTrial(m, c.artefacts, null, c.events);
      expect(qc.fev1).toBe('unusable');
      expect(qc.fvc).toBe('unusable');
      const iPeak = c.flow.indexOf(Math.max(...c.flow));
      for (let i = 1; i <= iPeak; i++) {
        expect(c.flow[i]).toBeGreaterThanOrEqual(c.flow[i - 1] - 1e-6);
      }
    }
  });
});
