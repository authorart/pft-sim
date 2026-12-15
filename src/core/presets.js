/**
 * Presets: named disease scenarios that seed a Session's physiology.
 *
 * Visible slider values (effort %, Raw factor, Est factor) are set by the Preset and
 * may then be overridden by the learner. Hidden shape parameters stay with the Preset
 * (and may also be overridden via settings in buildMechanics).
 *
 *  hetero        extra airway heterogeneity (slow-compartment fraction) → smooth concave limb
 *  collapse      dynamic intrathoracic airway collapse (0–1) → central spike + "dog-leg" knee in emphysema
 *  vcScale       vital-capacity scaling independent of recoil (chest wall / neuromuscular / obesity)
 *  muscle        maximal respiratory muscle drive (1 = normal) → blunted PEF & PIF when low
 *  expCap        expiratory flow ceiling as a fraction of predicted PEF (intrathoracic / fixed UAO)
 *  inspCap       inspiratory flow ceiling as a fraction of predicted PEF (extrathoracic / fixed UAO)
 *  inspFactor    PIF multiplier relative to normal PIF
 *  tlcScale      illustrative TLC scaling independent of recoil/Raw
 *  rvScale       optional RV scaling factor (null = derived from TLC − VC)
 *  frcShift      shift in FRC/TLC fraction (negative in obesity → low ERV & FRC; positive in air trapping)
 *  reversibility fraction of excess Raw / heterogeneity relieved by bronchodilator (Post phase)
 *  technique     probability of each technical fault per Trial
 */
export const PRESETS = [
  {
    id: 'normal',
    label: 'Normal',
    short: 'Normal',
    expected: 'Normal spirometry',
    description: 'Healthy lungs. Rapid rise to a sharp PEF at ~10–15 % of FVC, then a near-linear descent. Plateau reached within a few seconds.',
    sliders: { effort: 100, raw: 1, est: 1 },
    hidden: {
      hetero: 0,
      collapse: 0,
      vcScale: 1,
      muscle: 1,
      expCap: null,
      inspCap: null,
      inspFactor: 1,
      tlcScale: 1,
      rvScale: null,
      frcShift: 0,
      reversibility: 0.5,
    },
    technique: { slowStart: 0.04, cough: 0.04, earlyTermination: 0.05, submaxInspiration: 0.04 },
  },
  {
    id: 'asthma',
    label: 'Asthma (mild–moderate)',
    short: 'Asthma',
    expected: 'Obstruction with positive bronchodilator response',
    description: 'Reversible airway narrowing. Reduced FEV₁/FVC with a smoothly concave (scooped) expiratory limb. Post-bronchodilator FEV₁ improves markedly with reduced concavity and air trapping.',
    sliders: { effort: 100, raw: 1.95, est: 1 },
    hidden: {
      hetero: 0.28,
      collapse: 0.08,
      vcScale: 1,
      muscle: 1,
      expCap: null,
      inspCap: null,
      inspFactor: 1,
      tlcScale: 1.04,
      rvScale: null,
      frcShift: 0.04,
      reversibility: 0.65,
    },
    technique: { slowStart: 0.04, cough: 0.1, earlyTermination: 0.06, submaxInspiration: 0.04 },
  },
  {
    id: 'copd',
    label: 'Severe COPD / Emphysema',
    short: 'COPD',
    expected: 'Severe obstruction (low FVC from gas trapping may flag "possible mixed"), no significant bronchodilator response',
    description: 'Loss of elastic recoil and dynamic airway collapse. Brief initial spike followed by an abrupt "dog-leg" collapse into a deeply scooped low-flow tail; long expiratory time; hyperinflation (TLC ↑, RV ↑↑, IC/TLC ↓).',
    sliders: { effort: 100, raw: 2.05, est: 0.5 },
    hidden: {
      hetero: 0.36,
      collapse: 0.85,
      vcScale: 1,
      muscle: 0.95,
      expCap: null,
      inspCap: null,
      inspFactor: 0.95,
      tlcScale: 1.08,
      rvScale: null,
      frcShift: 0.12,
      reversibility: 0.08,
    },
    technique: { slowStart: 0.04, cough: 0.1, earlyTermination: 0.12, submaxInspiration: 0.05 },
  },
  {
    id: 'ipf',
    label: 'IPF / Parenchymal restriction',
    short: 'IPF',
    expected: 'Possible restriction (normal or high FEV₁/FVC, low FVC)',
    description: 'Stiff lungs (high elastic recoil). Tall, narrow "witch\'s hat" loop: preserved peak flow relative to small volume, steep linear descent, high FEV₁/FVC. TLC and RV both fall roughly in proportion.',
    sliders: { effort: 100, raw: 0.9, est: 2.15 },
    hidden: {
      hetero: 0,
      collapse: 0,
      vcScale: 1,
      muscle: 1,
      expCap: null,
      inspCap: null,
      inspFactor: 0.95,
      tlcScale: 0.62,
      rvScale: 0.64,
      frcShift: 0.02,
      reversibility: 0,
    },
    technique: { slowStart: 0.04, cough: 0.1, earlyTermination: 0.05, submaxInspiration: 0.04 },
  },
  {
    id: 'chestwall',
    label: 'Chest wall / Neuromuscular restriction',
    short: 'Neuromuscular',
    expected: 'Possible restriction / non-specific pattern with blunted PEF & PIF',
    description: 'Respiratory muscle weakness or chest-wall stiffness (e.g. kyphoscoliosis, ALS, myasthenia). Lungs are normal but the bellows are weak: reduced VC & ERV, preserved or slightly elevated RV (high RV/TLC), and blunted PEF and PIF.',
    sliders: { effort: 100, raw: 1, est: 1.1 },
    hidden: {
      hetero: 0,
      collapse: 0,
      vcScale: 0.62,
      muscle: 0.48,
      expCap: null,
      inspCap: null,
      inspFactor: 0.85,
      tlcScale: 0.72,
      rvScale: 1.18,
      frcShift: 0.04,
      reversibility: 0,
    },
    technique: { slowStart: 0.08, cough: 0.04, earlyTermination: 0.08, submaxInspiration: 0.08 },
  },
  {
    id: 'obesity',
    label: 'Obesity (extrapulmonary mass loading)',
    short: 'Obesity',
    expected: 'Normal spirometry (or mild FVC reduction) with markedly reduced ERV and FRC',
    description: 'Chest-wall and abdominal mass loading compresses the resting lung. Characteristically lowers ERV and FRC toward RV while preserving TLC, RV, and FEV₁/FVC (with compensatory ↑ IC).',
    sliders: { effort: 100, raw: 1.05, est: 1.05 },
    hidden: {
      hetero: 0.03,
      collapse: 0,
      vcScale: 0.92,
      muscle: 0.94,
      expCap: null,
      inspCap: null,
      inspFactor: 0.95,
      tlcScale: 0.95,
      rvScale: 1.0,
      frcShift: -0.11,
      reversibility: 0.1,
    },
    technique: { slowStart: 0.05, cough: 0.04, earlyTermination: 0.06, submaxInspiration: 0.05 },
  },
  {
    id: 'fixedUao',
    label: 'Fixed central airway obstruction',
    short: 'Fixed UAO',
    expected: 'Fixed upper-airway obstruction (flattened expiratory and inspiratory limbs)',
    description: 'Tracheal stenosis or goitre. Lumen does not change with transmural pressure: both expiratory and inspiratory limbs are flattened into box-like plateaus (FEF₅₀/FIF₅₀ ≈ 1).',
    sliders: { effort: 100, raw: 1, est: 1 },
    hidden: {
      hetero: 0,
      collapse: 0,
      vcScale: 1,
      muscle: 1,
      expCap: 0.38,
      inspCap: 0.34,
      inspFactor: 1,
      tlcScale: 1,
      rvScale: null,
      frcShift: 0,
      reversibility: 0,
    },
    technique: { slowStart: 0.04, cough: 0.04, earlyTermination: 0.05, submaxInspiration: 0.04 },
  },
  {
    id: 'veo',
    label: 'Variable extrathoracic obstruction',
    short: 'Variable extrathoracic',
    expected: 'Variable extrathoracic obstruction (flattened inspiratory limb)',
    description: 'Vocal cord paralysis or inducible laryngeal obstruction. Negative airway pressure on inspiration collapses the extrathoracic airway: flattened inspiratory plateau, preserved expiratory limb (FEF₅₀/FIF₅₀ > 1).',
    sliders: { effort: 100, raw: 1, est: 1 },
    hidden: {
      hetero: 0,
      collapse: 0,
      vcScale: 1,
      muscle: 1,
      expCap: null,
      inspCap: 0.24,
      inspFactor: 1,
      tlcScale: 1,
      rvScale: null,
      frcShift: 0,
      reversibility: 0,
    },
    technique: { slowStart: 0.04, cough: 0.04, earlyTermination: 0.05, submaxInspiration: 0.04 },
  },
  {
    id: 'vio',
    label: 'Variable intrathoracic obstruction',
    short: 'Variable intrathoracic',
    expected: 'Variable intrathoracic obstruction (flattened expiratory limb)',
    description: 'Tracheomalacia or lower tracheal mass. Positive pleural pressure on forced expiration narrows the intrathoracic airway: flattened expiratory plateau, preserved inspiratory limb (FEF₅₀/FIF₅₀ < 0.5).',
    sliders: { effort: 100, raw: 1, est: 1 },
    hidden: {
      hetero: 0,
      collapse: 0,
      vcScale: 1,
      muscle: 1,
      expCap: 0.22,
      inspCap: null,
      inspFactor: 1,
      tlcScale: 1,
      rvScale: null,
      frcShift: 0,
      reversibility: 0,
    },
    technique: { slowStart: 0.04, cough: 0.04, earlyTermination: 0.05, submaxInspiration: 0.04 },
  },
  {
    id: 'poorEffort',
    label: 'Submaximal / Poor effort artefact',
    short: 'Poor effort',
    expected: 'Unacceptable test — results not interpretable',
    description: 'Normal lungs, poor technique: submaximal blast (blunted rounded PEF), slow start (large BEV), cough in the first second, early termination, and incomplete inspiration.',
    sliders: { effort: 50, raw: 1, est: 1 },
    hidden: {
      hetero: 0,
      collapse: 0,
      vcScale: 1,
      muscle: 1,
      expCap: null,
      inspCap: null,
      inspFactor: 1,
      tlcScale: 1,
      rvScale: null,
      frcShift: 0,
      reversibility: 0.5,
    },
    technique: {
      slowStart: 0.65,
      cough: 0.45,
      earlyTermination: 0.65,
      submaxInspiration: 0.5,
      submaxEffort: 0.6,
      glotticClosure: 0.15,
    },
  },
];

export const presetById = (id) => PRESETS.find((p) => p.id === id) ?? PRESETS[0];

/** Default physiology settings for a Preset. */
export function settingsFromPreset(id) {
  const p = presetById(id);
  return { presetId: p.id, ...p.sliders, modified: false };
}
