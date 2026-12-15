/**
 * Tab 2 — Clinical basics: core parameters with interactive FVL & V–T curve anatomy,
 * indications, contraindications, and pre-test preparation.
 * Content follows ATS/ERS 2019 (Graham et al., AJRCCM 2019;200:e70–e88) and ERS/ATS 2022.
 */
import { store } from '../state.js';
import { buildMechanics, simulateManoeuvre, predictedLoop } from '../core/model.js';
import { settingsFromPreset } from '../core/presets.js';
import { measure } from '../core/measure.js';
import { createFvChart, createVtChart, setData, line, curvePoints, predictedDots, COLORS } from '../ui/charts.js';
import { $, $$, fmt } from '../ui/dom.js';

const PARAMS = [
  { id: 'FEV1', k: 'FEV₁', name: 'Forced expiratory volume in 1 s', unit: 'L',
    def: 'Volume exhaled in the first second of a forced expiration from TLC, timed from back-extrapolated time zero (t₀).',
    use: 'Main index of airflow limitation and severity (ERS/ATS 2022 uses FEV₁ z-score); tracks disease progression and bronchodilator response.' },
  { id: 'FVC', k: 'FVC', name: 'Forced vital capacity', unit: 'L',
    def: 'Total volume exhaled forcefully and completely after a maximal inspiration to TLC.',
    use: 'Low FVC suggests restriction, but can also reflect gas trapping in obstruction or poor effort — confirm restriction with TLC.' },
  { id: 'FEV1FVC', k: 'FEV₁/FVC', name: 'Ratio', unit: '%',
    def: 'Fraction of the vital capacity exhaled in the first second.',
    use: 'Defines airflow obstruction when below the LLN (5th percentile, z < −1.645). Falls with age, so a fixed 0.70 cut-off over-diagnoses the elderly.' },
  { id: 'FEF2575', k: 'FEF₂₅₋₇₅', name: 'Mid-expiratory flow', unit: 'L/s',
    def: 'Mean forced expiratory flow between 25 % and 75 % of FVC exhaled (middle half of the descending limb).',
    use: 'Effort-independent and reflects small-airway patency, but highly variable; not used alone to diagnose obstruction.' },
  { id: 'PEF', k: 'PEF', name: 'Peak expiratory flow', unit: 'L/s',
    def: 'Maximal expiratory flow achieved, normally within ~60–120 ms and the first 10–20 % of FVC.',
    use: 'Strongly effort-dependent; a blunted, delayed, or flat peak suggests submaximal effort, weakness, or upper-airway obstruction.' },
];

const EXTRA = [
  ['FET', 'Forced expiratory time — duration of forced expiration from t₀; EOFE is satisfied by a volume plateau (< 0.025 L over ≥ 1 s), FET ≥ 15 s, or repeatable maximal FVC.'],
  ['BEV', 'Back-extrapolated volume — volume exhaled before t₀; must be ≤ 5 % of FVC or 0.100 L, whichever is greater.'],
  ['FIVC', 'Forced inspiratory vital capacity — volume of maximal inspiration immediately following expiration; FIVC − FVC must be ≤ 0.100 L or 5 % of FVC, whichever is greater.'],
  ['PIF', 'Peak inspiratory flow — reduced with a flattened inspiratory limb in extrathoracic or fixed upper-airway obstruction.'],
  ['FEV₆', 'Volume exhaled at 6 s — a surrogate for FVC in screening settings (reported only if FET ≥ 6 s or plateau reached).'],
];

const PATTERNS = [
  { id: 'normal', label: 'Normal', note: 'Sharp early PEF (~10–15 % FVC), near-linear descending limb, smooth semi-elliptical inspiratory loop, plateau reached within ~5–6 s.' },
  { id: 'copd', label: 'Obstructive (COPD)', note: 'Reduced FEV₁/FVC, sharp low PEF with profound concave ("scooped") descending limb from dynamic airway collapse, and prolonged emptying (FET > 10 s).' },
  { id: 'ipf', label: 'Restrictive (IPF)', note: 'Small, tall-and-narrow "witch\'s hat" loop: low FVC, preserved or high FEV₁/FVC, steep linear descent due to increased elastic recoil, rapid emptying.' },
  { id: 'fixedUao', label: 'Upper airway (Fixed)', note: 'Truncated box-like plateaus on both expiratory and inspiratory limbs because the fixed central stenosis limits flow regardless of effort.' },
];

const INDICATIONS = {
  Diagnosis: [
    'Evaluate symptoms, signs or abnormal laboratory tests (dyspnoea, wheeze, chronic cough, abnormal imaging)',
    'Measure the physiological effect of disease',
    'Screen individuals at risk of lung disease (e.g. smokers)',
    'Assess pre-operative risk',
    'Assess prognosis',
  ],
  Monitoring: [
    'Response to therapy (asthma, COPD, interstitial lung disease)',
    'Disease progression',
    'Exacerbations and recovery',
    'Effects of occupational / environmental exposures',
    'Adverse reactions to drugs with pulmonary toxicity (amiodarone, methotrexate, bleomycin)',
  ],
  'Disability / impairment': [
    'Rehabilitation programme assessment',
    'Insurance evaluation',
    'Medico-legal assessment',
  ],
  Other: [
    'Research and clinical trials; epidemiological surveys',
    'Derivation of reference equations',
    'Pre-employment and lung-health monitoring for at-risk occupations',
    'Assessment before at-risk physical activities (e.g. diving)',
  ],
};

const CONTRA = {
  'Increased myocardial demand or blood-pressure changes': [
    'Acute myocardial infarction within 1 week',
    'Systemic hypotension or severe hypertension',
    'Significant atrial/ventricular arrhythmia',
    'Non-compensated heart failure',
    'Uncontrolled pulmonary hypertension; acute cor pulmonale',
    'Clinically unstable pulmonary embolism',
    'History of syncope related to forced expiration or cough',
  ],
  'Increased intracranial / intra-ocular pressure': [
    'Cerebral aneurysm',
    'Brain surgery within 4 weeks',
    'Recent concussion with continuing symptoms',
    'Eye surgery within 1 week',
  ],
  'Increased sinus / middle-ear pressure': ['Sinus or middle-ear surgery or infection within 1 week'],
  'Increased intrathoracic / intra-abdominal pressure': [
    'Pneumothorax',
    'Thoracic surgery within 4 weeks',
    'Abdominal surgery within 4 weeks',
    'Late-term pregnancy',
    'Thoracic or abdominal aortic aneurysm (clinical judgement)',
  ],
  'Infection control': [
    'Active or suspected transmissible respiratory/systemic infection, including tuberculosis',
    'Haemoptysis, significant secretions, oral lesions or bleeding',
  ],
};

const WITHHOLD = [
  ['SABA', 'salbutamol (albuterol)', '4–6 h'],
  ['SAMA', 'ipratropium bromide', '12 h'],
  ['LABA', 'formoterol, salmeterol', '24 h'],
  ['Ultra-LABA', 'indacaterol, vilanterol, olodaterol', '36 h'],
  ['LAMA', 'tiotropium, umeclidinium, aclidinium, glycopyrronium', '36–48 h'],
];

const AVOID = [
  ['Smoking, vaping or water-pipe use', '≥ 1 h', 'acute bronchoconstriction'],
  ['Intoxicants (alcohol)', '≥ 8 h', 'coordination and comprehension'],
  ['Vigorous exercise', '≥ 1 h', 'exercise-induced bronchoconstriction'],
  ['Tight clothing restricting chest/abdomen', 'on the day', 'external restriction'],
  ['Large meal', '≥ 2 h', 'diaphragm splinting (ATS/ERS 2005 advice)'],
];

const list = (items) => `<ul class="list-disc space-y-1 pl-5 text-sm text-slate-700">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;

let root;
let fvChart;
let vtChart;
let activeParam = 'FEV1';
let activePattern = 'normal';

export function mount(el) {
  root = el;
  el.innerHTML = `
  <div class="mb-5">
    <h2 class="h2">Clinical Basics, Indications &amp; Preparation</h2>
    <p class="lead">What spirometry measures, how each parameter maps onto the curves, when to order or defer testing, and how to prepare the patient.</p>
  </div>

  <h3 class="h3 mb-3">Core parameters <span class="text-xs font-normal text-slate-500">· click a card to highlight it on the curves below</span></h3>
  <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5" id="bas-param-cards">
    ${PARAMS.map((p) => `
      <button type="button" data-param="${p.id}" class="card card-pad text-left transition hover:border-indigo-300">
        <p class="text-xl font-bold text-indigo-700">${p.k}</p>
        <p class="text-xs font-medium text-slate-500">${p.name} · ${p.unit}</p>
        <p class="mt-2 text-sm text-slate-700">${p.def}</p>
        <p class="mt-2 text-xs text-slate-600"><b>Clinical use:</b> ${p.use}</p>
      </button>`).join('')}
  </div>

  <div class="card card-pad mt-5">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 class="h3">Interactive Curve Anatomy</h3>
        <p class="text-xs text-slate-500">Compare how landmarks and loop shapes behave across classic patterns (generated live for the current Subject).</p>
      </div>
      <div class="flex flex-wrap items-center gap-1.5" id="bas-patterns">
        ${PATTERNS.map((p) => `<button type="button" class="chip" data-pattern="${p.id}" aria-pressed="${p.id === activePattern}">${p.label}</button>`).join('')}
      </div>
    </div>
    <div class="mb-3 flex flex-wrap items-center gap-1.5" id="bas-param-chips">
      <span class="mr-1 text-xs font-medium text-slate-500">Highlight:</span>
      ${[...PARAMS.map((p) => [p.id, p.k]), ['PIF', 'PIF / FIVC']].map(([id, label]) =>
        `<button type="button" class="chip" data-param="${id}" aria-pressed="${id === activeParam}">${label}</button>`).join('')}
    </div>
    <div class="grid grid-cols-1 gap-4 md:grid-cols-5">
      <div class="md:col-span-2">
        <p class="mb-1 text-xs font-semibold text-slate-600">Flow–Volume loop <span class="font-normal text-slate-400">(2:1 scale)</span></p>
        <div class="chart-fv relative h-72"><canvas id="bas-fv" aria-label="Annotated flow-volume loop"></canvas></div>
      </div>
      <div class="md:col-span-3">
        <p class="mb-1 text-xs font-semibold text-slate-600">Volume–Time spirogram</p>
        <div class="chart-vt relative h-72"><canvas id="bas-vt" aria-label="Annotated volume-time curve"></canvas></div>
      </div>
    </div>
    <div id="bas-curve-note" class="callout-info mt-3 text-xs"></div>
  </div>

  <div class="card card-pad mt-4">
    <p class="card-title mb-2">Also reported</p>
    <dl class="grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
      ${EXTRA.map(([k, d]) => `<div><dt class="inline font-semibold text-slate-800">${k}</dt> <dd class="inline text-slate-600">— ${d}</dd></div>`).join('')}
    </dl>
  </div>

  <div class="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-2">
    <div class="card card-pad">
      <div class="mb-3 flex items-center justify-between"><h3 class="h3">Indications</h3><span class="tag-std">ATS/ERS 2019 Table 1</span></div>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        ${Object.entries(INDICATIONS).map(([g, items]) => `<div><p class="mb-1 text-sm font-semibold text-slate-800">${g}</p>${list(items)}</div>`).join('')}
      </div>
    </div>
    <div class="card card-pad">
      <div class="mb-3 flex items-center justify-between"><h3 class="h3">Relative contraindications</h3><span class="tag-std">ATS/ERS 2019 Table 2</span></div>
      <div class="space-y-3">
        ${Object.entries(CONTRA).map(([g, items]) => `<div><p class="mb-1 text-sm font-semibold text-slate-800">${g}</p>${list(items)}</div>`).join('')}
      </div>
      <p class="callout-warn mt-3 text-xs">These are <b>relative</b>: the ordering clinician weighs risk against benefit. Stop the test if the patient has pain during the manoeuvre.</p>
    </div>
  </div>

  <div class="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-2">
    <div class="card card-pad">
      <div class="mb-3 flex items-center justify-between"><h3 class="h3">Bronchodilator withholding times</h3><span class="tag-std">ATS/ERS 2019 Table 8</span></div>
      <table class="tbl">
        <thead><tr><th>Class</th><th>Examples</th><th class="num">Withhold</th></tr></thead>
        <tbody>${WITHHOLD.map(([c, e, t]) => `<tr><td class="font-semibold">${c}</td><td class="text-slate-600">${e}</td><td class="num font-semibold">${t}</td></tr>`).join('')}</tbody>
      </table>
      <p class="mt-2 text-xs text-slate-500">With dual bronchodilators, use the longer withholding time. Withhold only when the question is diagnostic (e.g. bronchodilator responsiveness); to assess control on treatment, keep taking them and record the time of the last dose.</p>
    </div>
    <div class="card card-pad">
      <div class="mb-3 flex items-center justify-between"><h3 class="h3">Activities to avoid before testing</h3><span class="tag-std">ATS/ERS 2019 Table 5</span></div>
      <table class="tbl">
        <thead><tr><th>Avoid</th><th class="num">Before test</th><th>Why</th></tr></thead>
        <tbody>${AVOID.map(([a, t, w]) => `<tr><td class="font-medium">${a}</td><td class="num font-semibold">${t}</td><td class="text-xs text-slate-600">${w}</td></tr>`).join('')}</tbody>
      </table>
    </div>
  </div>

  <div class="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-2">
    <div class="card card-pad">
      <h3 class="h3 mb-2">On the day</h3>
      ${list([
        'Confirm identity, age, birth sex and ethnicity; measure height and weight without shoes',
        'Ask about recent illness, medication timing and the activities above; note symptoms',
        'Seat the patient upright with feet flat, chin slightly elevated; use a noseclip',
        'Loosen tight clothing; dentures usually left in unless poorly fitting',
        'Explain and demonstrate the manoeuvre; coach vigorously throughout',
      ])}
    </div>
    <div class="card card-pad">
      <h3 class="h3 mb-2">Bronchodilator responsiveness test</h3>
      ${list([
        'After the pre-bronchodilator set, give <b>salbutamol 400 µg</b> (4 × 100 µg separate puffs via spacer)',
        'Wait <b>15 minutes</b> (30 minutes if ipratropium 160 µg is used)',
        'Repeat the forced manoeuvres to obtain a new acceptable, repeatable set',
        'ERS/ATS 2022: positive if FEV₁ or FVC increases by <b>&gt; 10 % of the predicted value</b>',
        'Legacy ATS/ERS 2005: ≥ 12 % <b>and</b> ≥ 200 mL from baseline',
      ])}
    </div>
  </div>`;

  fvChart = createFvChart($('#bas-fv', el));
  vtChart = createVtChart($('#bas-vt', el));

  el.addEventListener('click', (e) => {
    const pBtn = e.target.closest('[data-param]');
    if (pBtn) {
      activeParam = pBtn.dataset.param;
      renderAnatomy();
      return;
    }
    const patBtn = e.target.closest('[data-pattern]');
    if (patBtn) {
      activePattern = patBtn.dataset.pattern;
      renderAnatomy();
    }
  });

  store.on('subject', renderAnatomy);
  store.on('options', renderAnatomy);
  renderAnatomy();
}

export function onShow() {
  renderAnatomy();
}

function renderAnatomy() {
  if (!root || !fvChart || !vtChart) return;
  const { subject, refSet } = store.state;
  const predCurve = predictedLoop(subject, refSet);
  const predM = measure(predCurve);
  const predPts = curvePoints(predCurve, predM);

  const mech = buildMechanics(subject, settingsFromPreset(activePattern), { refSet });
  const curve = simulateManoeuvre(mech, {});
  const m = measure(curve);
  const pts = curvePoints(curve, m);

  $$('#bas-patterns .chip', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pattern === activePattern)));
  $$('#bas-param-chips .chip', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.param === activeParam)));
  $$('#bas-param-cards [data-param]', root).forEach((c) => {
    const on = c.dataset.param === activeParam;
    c.classList.toggle('ring-2', on);
    c.classList.toggle('ring-indigo-500', on);
    c.classList.toggle('bg-indigo-50/40', on);
  });

  const fvSets = [];
  const vtSets = [];
  if (activePattern !== 'normal') {
    fvSets.push(line('Normal ref', predPts.fv, COLORS.pred, { width: 1.5, dash: [5, 4], order: 10 }));
    vtSets.push(line('Normal ref', predPts.vt, COLORS.pred, { width: 1.5, dash: [5, 4], order: 10 }));
    const fvDots = predictedDots(predCurve, predM, 'fv');
    const vtDots = predictedDots(predCurve, predM, 'vt');
    if (fvDots) fvSets.push(fvDots);
    if (vtDots) vtSets.push(vtDots);
  }
  const patObj = PATTERNS.find((p) => p.id === activePattern) ?? PATTERNS[0];
  fvSets.push(line(patObj.label, pts.fv, COLORS.pre, { width: 2.6, order: 1 }));
  vtSets.push(line(patObj.label, pts.vt, COLORS.pre, { width: 2.6, order: 1 }));

  // Build targeted highlight annotations for the selected parameter
  const accent = '#e11d48';
  const fvAnn = {};
  const vtAnn = {};
  let paramReadout = '';

  const vPef = m.vPef ?? curve.vol[curve.flow.indexOf(Math.max(...curve.flow))];

  if (activeParam === 'FEV1') {
    // Find flow at volume = FEV1
    const iFev1 = curve.vol.findIndex((v) => v >= m.FEV1);
    const fAtFev1 = iFev1 >= 0 ? curve.flow[iFev1] : 0;
    fvAnn.fev1V = { type: 'line', xMin: m.FEV1, xMax: m.FEV1, yMin: 0, yMax: fAtFev1, borderColor: accent, borderWidth: 2, borderDash: [4, 3] };
    fvAnn.fev1Pt = { type: 'point', xValue: m.FEV1, yValue: fAtFev1, radius: 5, backgroundColor: accent, borderColor: '#fff', borderWidth: 1.5 };
    fvAnn.fev1Lbl = { type: 'label', xValue: m.FEV1, yValue: fAtFev1, yAdjust: -14, xAdjust: 18, content: `FEV₁ (${fmt(m.FEV1)} L)`, color: accent, font: { size: 11, weight: '700' } };

    vtAnn.t1 = { type: 'line', xMin: 1, xMax: 1, yMin: 0, yMax: m.FEV1, borderColor: accent, borderWidth: 2, borderDash: [4, 3] };
    vtAnn.pt = { type: 'point', xValue: 1, yValue: m.FEV1, radius: 5, backgroundColor: accent, borderColor: '#fff', borderWidth: 1.5 };
    vtAnn.lbl = { type: 'label', xValue: 1, yValue: m.FEV1, xAdjust: 42, yAdjust: 10, content: `FEV₁ = ${fmt(m.FEV1)} L at 1.0 s`, color: accent, font: { size: 11, weight: '700' } };
    paramReadout = `<b>FEV₁ = ${fmt(m.FEV1)} L</b> (Normal ref ${fmt(predM.FEV1)} L): read directly on the Volume–Time curve at t = 1.0 s after t₀, and marks the 1-second volume point on the Flow–Volume loop.`;
  } else if (activeParam === 'FVC') {
    fvAnn.fvcPt = { type: 'point', xValue: m.FVC, yValue: 0, radius: 5, backgroundColor: accent, borderColor: '#fff', borderWidth: 1.5 };
    fvAnn.fvcLbl = { type: 'label', xValue: m.FVC, yValue: 0, yAdjust: -16, xAdjust: -14, content: `FVC (${fmt(m.FVC)} L)`, color: accent, font: { size: 11, weight: '700' } };
    vtAnn.fvcLine = { type: 'line', yMin: m.FVC, yMax: m.FVC, borderColor: accent, borderWidth: 1.8, borderDash: [4, 3] };
    vtAnn.fvcLbl = { type: 'label', xValue: Math.max(2.5, m.FET * 0.6), yValue: m.FVC, yAdjust: -12, content: `FVC = ${fmt(m.FVC)} L (FET ${fmt(m.FET, 1)} s)`, color: accent, font: { size: 11, weight: '700' } };
    paramReadout = `<b>FVC = ${fmt(m.FVC)} L</b> (Normal ref ${fmt(predM.FVC)} L): total width of the Flow–Volume loop along the X-axis and the plateau height on the Volume–Time curve.`;
  } else if (activeParam === 'FEV1FVC') {
    vtAnn.t1 = { type: 'line', xMin: 1, xMax: 1, yMin: 0, yMax: m.FEV1, borderColor: accent, borderWidth: 2, borderDash: [4, 3] };
    vtAnn.pt = { type: 'point', xValue: 1, yValue: m.FEV1, radius: 5, backgroundColor: accent };
    vtAnn.fvc = { type: 'line', yMin: m.FVC, yMax: m.FVC, borderColor: '#059669', borderWidth: 1.5, borderDash: [4, 3] };
    vtAnn.lbl = { type: 'label', xValue: Math.max(2.8, m.FET * 0.45), yValue: (m.FEV1 + m.FVC) / 2, content: `FEV₁/FVC = ${fmt(m.FEV1FVC * 100, 1)} %`, color: accent, font: { size: 11, weight: '700' }, backgroundColor: 'rgba(255,255,255,0.85)', padding: 4 };
    fvAnn.box = { type: 'box', xMin: 0, xMax: m.FEV1, yMin: 0, backgroundColor: 'rgba(225,29,72,0.08)', borderColor: accent, borderWidth: 1, borderDash: [3, 3] };
    fvAnn.lbl = { type: 'label', xValue: m.FEV1 / 2, yValue: m.PEF * 0.3, content: `${fmt(m.FEV1FVC * 100, 0)}% in 1 s`, color: accent, font: { size: 11, weight: '700' } };
    paramReadout = `<b>FEV₁/FVC = ${fmt(m.FEV1FVC * 100, 1)} %</b> (Normal ref ${fmt(predM.FEV1FVC * 100, 1)} %): proportion of FVC exhaled in the first second — falls below LLN in airflow obstruction, stays normal/high in restriction.`;
  } else if (activeParam === 'FEF2575') {
    const v25 = 0.25 * m.FVC;
    const v75 = 0.75 * m.FVC;
    fvAnn.band = { type: 'box', xMin: v25, xMax: v75, yMin: 0, backgroundColor: 'rgba(225,29,72,0.10)', borderColor: accent, borderWidth: 1, borderDash: [3, 3] };
    fvAnn.pt50 = { type: 'point', xValue: 0.5 * m.FVC, yValue: m.FEF50, radius: 4.5, backgroundColor: accent };
    fvAnn.lbl = { type: 'label', xValue: 0.5 * m.FVC, yValue: Math.max(1.2, m.FEF50 + 1.4), content: `25–75% FVC · FEF₂₅₋₇₅ ${fmt(m.FEF2575)} L/s`, color: accent, font: { size: 10.5, weight: '700' }, backgroundColor: 'rgba(255,255,255,0.85)', padding: 3 };
    vtAnn.band = { type: 'box', yMin: v25, yMax: v75, backgroundColor: 'rgba(225,29,72,0.08)', borderColor: accent, borderWidth: 1, borderDash: [3, 3] };
    vtAnn.lbl = { type: 'label', xValue: Math.max(2.5, m.FET * 0.5), yValue: 0.5 * m.FVC, content: `Mid-volume slope = ${fmt(m.FEF2575)} L/s`, color: accent, font: { size: 11, weight: '700' }, backgroundColor: 'rgba(255,255,255,0.85)', padding: 3 };
    paramReadout = `<b>FEF₂₅₋₇₅ = ${fmt(m.FEF2575)} L/s</b> (FEF₅₀ = ${fmt(m.FEF50)} L/s): average flow across the effort-independent middle 50 % of FVC; drops sharply when the expiratory limb scoops inward.`;
  } else if (activeParam === 'PEF') {
    fvAnn.pt = { type: 'point', xValue: vPef, yValue: m.PEF, radius: 5.5, backgroundColor: accent, borderColor: '#fff', borderWidth: 1.5 };
    fvAnn.lbl = { type: 'label', xValue: vPef, yValue: m.PEF, xAdjust: 42, yAdjust: 2, content: `PEF = ${fmt(m.PEF, 1)} L/s`, color: accent, font: { size: 11, weight: '700' } };
    vtAnn.pt = { type: 'point', xValue: m.timeToPef, yValue: vPef, radius: 4.5, backgroundColor: accent };
    vtAnn.lbl = { type: 'label', xValue: m.timeToPef, yValue: vPef, xAdjust: 58, yAdjust: 4, content: `Steepest slope at ${Math.round(m.timeToPef * 1000)} ms`, color: accent, font: { size: 10.5, weight: '700' } };
    paramReadout = `<b>PEF = ${fmt(m.PEF, 1)} L/s</b> reached at ${Math.round(m.timeToPef * 1000)} ms (${fmt((vPef / m.FVC) * 100, 0)} % of FVC): highest point on the Flow–Volume loop and steepest slope on Volume–Time.`;
  } else if (activeParam === 'PIF') {
    fvAnn.pt = { type: 'point', xValue: 0.5 * m.FVC, yValue: -m.PIF, radius: 5, backgroundColor: accent, borderColor: '#fff', borderWidth: 1.5 };
    fvAnn.lbl = { type: 'label', xValue: 0.5 * m.FVC, yValue: -m.PIF, yAdjust: 14, content: `PIF = ${fmt(m.PIF, 1)} L/s · FIVC = ${fmt(m.FIVC)} L`, color: accent, font: { size: 10.5, weight: '700' } };
    paramReadout = `<b>PIF = ${fmt(m.PIF, 1)} L/s · FIVC = ${fmt(m.FIVC)} L</b> (FEF₅₀/FIF₅₀ = ${fmt(m.FEF50 / m.FIF50, 2)}): the negative-flow lower loop reflects forced inspiration back to TLC and exposes extrathoracic or fixed upper-airway obstruction.`;
  }

  setData(fvChart, fvSets, { kind: 'fv', annotations: fvAnn });
  setData(vtChart, vtSets, { kind: 'vt', annotations: vtAnn });

  $('#bas-curve-note', root).innerHTML = `${paramReadout}<br/><span class="text-slate-600"><b>${patObj.label} pattern:</b> ${patObj.note}</span>`;
}
