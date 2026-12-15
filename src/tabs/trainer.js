/**
 * Tab 5 — Algorithmic interpretation trainer.
 * A: step-by-step walkthrough of the Simulator's current Session (ERS/ATS 2022 or Legacy)
 *    with a PRISm-accurate ERS/ATS 2022 Figure 8 flowchart.
 * B: "Interpret This Case" — randomised cases with toggleable clinical vignettes,
 *    complete Pre/Post + BDR + UAO metrics, inline chart legend, and graded feedback.
 */
import { store } from '../state.js';
import { PRESETS, presetById, settingsFromPreset } from '../core/presets.js';
import { ETHNIC_GROUPS, REFERENCE_SETS } from '../core/reference.js';
import { autoRun, giveBronchodilator, generateCompleteSession } from '../core/session.js';
import { interpretSession, compareAll, PATTERN_LABELS, UAO_LABELS } from '../core/interpret.js';
import { predictedLoop } from '../core/model.js';
import { measure } from '../core/measure.js';
import { createFvChart, createVtChart, setData, line, curvePoints, predictedDots, COLORS } from '../ui/charts.js';
import { $, $$, fmt, zClass, gradeTag, escapeHtml } from '../ui/dom.js';

let root;
let caseFv;
let caseVt;
let current = null; // { session, preset, vignette, answered, pred, predRefSet }
let blindMode = false;
const score = { correct: 0, total: 0, cases: 0 };

const STATUS_CLS = {
  normal: 'border-emerald-300 bg-emerald-50',
  abnormal: 'border-rose-300 bg-rose-50',
  warning: 'border-amber-300 bg-amber-50',
  info: 'border-slate-200 bg-slate-50',
};

const VIGNETTES = {
  normal: [
    'Referred for pre-operative pulmonary risk assessment prior to elective knee arthroplasty. Asymptomatic non-smoker with good exercise tolerance.',
    'Occupational surveillance spirometry for an asymptomatic warehouse supervisor. No respiratory symptoms or inhaler use.',
  ],
  asthma: [
    'Presents with episodic chest tightness, nocturnal cough, and wheeze triggered by cold air and exercise. Never-smoker; symptoms improve with an inhaled reliever.',
    'Referred for intermittent wheezing and exertional dyspnoea worse during spring pollen season. Normal chest radiograph.',
  ],
  copd: [
    '45-pack-year smoking history with progressive exertional dyspnoea over 4 years and daily morning productive cough. Hyperinflated lung fields on chest X-ray.',
    'Retired construction worker (50 pack-years) with chronic breathlessness climbing one flight of stairs and frequent winter exacerbations.',
  ],
  ipf: [
    '14-month history of progressive exertional dyspnoea and dry non-productive cough. Bibasilar fine "Velcro" inspiratory crackles and finger clubbing on examination.',
    'Progressive shortness of breath with dry cough over 1 year. High-resolution CT shows subpleural basal reticulation and traction bronchiectasis.',
  ],
  chestwall: [
    'Progressive orthopnoea, morning headaches, and weak cough over 8 months. Exam shows reduced chest expansion and paradoxical abdominal motion when supine.',
    'Long-standing severe thoracic kyphoscoliosis with exertional dyspnoea and reduced maximal inspiratory pressure.',
  ],
  obesity: [
    'BMI > 38 kg/m² referred for exertional dyspnoea on inclines and daytime somnolence. Clear lung fields on auscultation and normal chest radiograph.',
    'Pre-bariatric surgery evaluation with mild exertional breathlessness; no wheeze, no smoking history, clear lungs.',
  ],
  fixedUao: [
    'Progressive dyspnoea and audible monophonic inspiratory and expiratory stridor 3 months after prolonged ICU intubation.',
    'Increasing shortness of breath on mild exertion with a large multinodular neck mass causing tracheal compression on CT.',
  ],
  veo: [
    'Episodic throat tightness, hoarseness, and inspiratory stridor triggered by exercise and strong odours; poor response to inhaled bronchodilators.',
    'New exertional stridor and breathy voice following recent thyroidectomy.',
  ],
  vio: [
    'Barking "seal-like" cough, recurrent lower respiratory infections, and refractory dyspnoea despite maximal bronchodilator therapy; expiratory central-airway collapse suspected.',
    'Progressive dyspnoea and focal expiratory wheeze over the sternum; chest CT notes a lower paratracheal mass abutting the distal trachea.',
  ],
  poorEffort: [
    'Referred for routine dyspnoea evaluation; patient appears fatigued, struggles to coordinate mouthpiece seal, and coughs intermittently during coaching.',
    'First-time spirometry in an anxious patient with mild chest wall soreness who hesitates at the start of forced expiration.',
  ],
};

export function mount(el) {
  root = el;
  try {
    Object.assign(score, JSON.parse(localStorage.getItem('pft-sim-score') || '{}'));
  } catch {
    /* storage unavailable */
  }
  el.innerHTML = `
  <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h2 class="h2">Interpretation Trainer</h2>
      <p class="lead">Follow the ATS/ERS algorithm step by step on your Simulator Session, then test yourself on randomised clinical cases.</p>
    </div>
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <span class="text-slate-500">Standard</span>
      <div class="seg" id="tr-std"><button data-std="ers2022">ERS/ATS 2022</button><button data-std="legacy">Legacy</button></div>
      <div class="seg" id="tr-ratio" hidden><button data-ratio="lln">Ratio &lt; LLN</button><button data-ratio="fixed">Ratio &lt; 0.70</button></div>
    </div>
  </div>

  <div class="card card-pad">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 class="h3">A · Step-by-step: your Simulator Session</h3>
      <span id="tr-session-label" class="text-xs text-slate-500"></span>
    </div>
    <div id="tr-walk"></div>
  </div>

  <div class="card card-pad mt-5">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 class="h3">B · Interpret This Case</h3>
      <div class="flex flex-wrap items-center gap-3 text-xs">
        <label class="flex cursor-pointer items-center gap-1.5 text-slate-600">
          <input id="tr-blind" type="checkbox" /> Blind mode (hide vignette)
        </label>
        <span id="tr-score" class="text-slate-600"></span>
        <button id="tr-reset-score" class="btn-ghost px-2 py-1 text-xs">Reset score</button>
        <button id="tr-new" class="btn-primary">New case</button>
      </div>
    </div>
    <div id="tr-case" class="grid grid-cols-1 gap-5 lg:grid-cols-12">
      <div class="lg:col-span-7">
        <div id="tr-case-head" class="mb-2 text-sm"></div>
        <div id="tr-vignette" class="callout-info mb-3 text-xs"></div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-5">
          <div class="sm:col-span-2">
            <p class="mb-1 text-[11px] font-semibold text-slate-500">Flow–Volume loop (2:1)</p>
            <div class="chart-fv-sm relative h-56"><canvas id="tr-fv"></canvas></div>
          </div>
          <div class="sm:col-span-3">
            <p class="mb-1 text-[11px] font-semibold text-slate-500">Volume–Time curve</p>
            <div class="chart-vt-sm relative h-56"><canvas id="tr-vt"></canvas></div>
          </div>
        </div>
        <div class="chart-legend mt-1.5 flex flex-wrap items-center gap-4 text-[11px] text-slate-600">
          <span><span class="inline-block h-0.5 w-4 align-middle" style="background:${COLORS.pre}"></span> Pre (best)</span>
          <span><span class="inline-block h-0.5 w-4 align-middle" style="background:${COLORS.post}"></span> Post-BD (best)</span>
          <span><span class="inline-block h-0.5 w-4 border-t-2 border-dashed align-middle" style="border-color:${COLORS.pred}"></span> Predicted</span>
        </div>
        <div class="mt-3 overflow-x-auto"><table class="tbl text-xs" id="tr-table"></table></div>
        <p id="tr-table-note" class="mt-1.5 text-[11px] text-slate-500"></p>
      </div>
      <form id="tr-form" class="space-y-3 lg:col-span-5"></form>
    </div>
    <div id="tr-feedback" class="mt-4"></div>
  </div>`;

  caseFv = createFvChart($('#tr-fv', el), { compact: false, legend: false });
  caseVt = createVtChart($('#tr-vt', el), { compact: false, legend: false });

  $('#tr-std', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-std]');
    if (!b) return;
    store.setOption('standard', b.dataset.std);
  });
  $('#tr-ratio', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-ratio]');
    if (b) store.setOption('ratioMethod', b.dataset.ratio);
  });
  $('#tr-blind', el).addEventListener('change', (e) => {
    blindMode = e.target.checked;
    if (current) $('#tr-vignette', root).hidden = blindMode;
  });
  $('#tr-new', el).addEventListener('click', newCase);
  $('#tr-reset-score', el).addEventListener('click', () => {
    Object.assign(score, { correct: 0, total: 0, cases: 0 });
    saveScore();
  });
  $('#tr-form', el).addEventListener('change', (e) => {
    if (e.target.name === 'quality') syncFormQualityState();
  });
  $('#tr-form', el).addEventListener('submit', (e) => {
    e.preventDefault();
    gradeCase();
  });

  store.on('session', renderWalk);
  store.on('options', () => {
    syncToggles();
    renderWalk();
    if (current) {
      const saved = snapshotForm();
      renderCase({ preserveForm: saved });
      if (current.answered && saved.quality) gradeCase({ rescoreOnly: true });
    }
  });
  syncToggles();
  renderWalk();
  newCase();
  saveScore();
}

export function onShow() {
  syncToggles();
  renderWalk();
}

function syncToggles() {
  const s = store.state;
  $$('#tr-std button', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.std === s.standard)));
  $('#tr-ratio', root).hidden = s.standard !== 'legacy';
  $$('#tr-ratio button', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ratio === s.ratioMethod)));
}

function opts() {
  const s = store.state;
  return { refSet: s.refSet, standard: s.standard, ratioMethod: s.ratioMethod };
}

/* ------------------------------------------------------------------ */
/* A · Walkthrough                                                     */
/* ------------------------------------------------------------------ */

function renderWalk() {
  if (!root) return;
  const s = store.state;
  const sess = s.session;
  const p = presetById(s.settings.presetId);
  $('#tr-session-label', root).textContent = `${p.label}${s.settings.modified ? ' (modified)' : ''} · ${s.subject.age} y ${s.subject.sex} ${s.subject.heightCm} cm`;
  if (!sess.pre.trials.length) {
    $('#tr-walk', root).innerHTML = `<div class="rounded-lg bg-slate-50 p-6 text-center text-sm text-slate-600">
      No Trials yet in the Simulator.
      <div class="mt-3 flex justify-center gap-2">
        <button class="btn-primary" id="tr-gen">Run a full Session (Pre + Post) now</button>
        <button class="btn-secondary" id="tr-goto-sim">Go to Simulator</button>
      </div></div>`;
    $('#tr-gen', root).addEventListener('click', () => {
      autoRun(sess, 'pre');
      giveBronchodilator(sess);
      autoRun(sess, 'post');
      store.touchSession();
    });
    $('#tr-goto-sim', root).addEventListener('click', () => document.dispatchEvent(new CustomEvent('pft:navigate', { detail: 'simulator' })));
    return;
  }
  const r = interpretSession(sess, opts());
  $('#tr-walk', root).innerHTML = `
    <div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
      <div class="lg:col-span-5">${flowchart(r)}</div>
      <ol class="space-y-2 lg:col-span-7">
        ${r.steps.map((st) => `<li class="rounded-lg border p-3 ${STATUS_CLS[st.status]}">
          <div class="flex flex-wrap items-baseline justify-between gap-2"><p class="text-sm font-semibold text-slate-800">${st.title}</p>
          <p class="text-sm font-semibold">${escapeHtml(st.finding)}</p></div>
          <p class="mt-1 text-xs text-slate-600">${st.detail}</p></li>`).join('')}
      </ol>
    </div>
    <div class="callout-std mt-4"><b>Conclusion:</b> ${escapeHtml(r.summary)}</div>
    ${!sess.post ? '<p class="mt-2 text-xs text-slate-500">Tip: give a bronchodilator in the Simulator to complete Step 4.</p>' : ''}`;
}

/** ERS/ATS 2022 Figure 8 decision tree (handles PRISm accurately without contradicting FVC ≥ LLN). */
function flowchart(r) {
  const s = store.state;
  const fixed = s.standard === 'legacy' && s.ratioMethod === 'fixed';
  const ratioQ = fixed ? 'FEV₁/FVC ≥ 0.70?' : 'FEV₁/FVC ≥ LLN?';
  const pat = r.pattern;
  const obs = pat === 'obstruction' || pat === 'mixed';
  const isPrism = Boolean(r.prism) || (pat === 'restriction' && r.values?.FVC?.belowLLN === false && r.values?.FEV1?.belowLLN === true);
  const fvcNormalNonObs = !obs && (pat === 'normal' || isPrism);
  const fvcLowNonObs = !obs && pat === 'restriction' && !isPrism;

  const on = (cond) => (cond ? '#4f46e5' : '#cbd5e1');
  const box = (x, y, w, text, active, fill = '#fff') =>
    `<g><rect x="${x - w / 2}" y="${y - 17}" width="${w}" height="34" rx="8" fill="${active ? '#eef2ff' : fill}" stroke="${active ? '#4f46e5' : '#cbd5e1'}" stroke-width="${active ? 2 : 1}"/>
     <text x="${x}" y="${y + 4}" text-anchor="middle" font-size="11.5" font-weight="${active ? 700 : 500}" fill="${active ? '#3730a3' : '#64748b'}">${text}</text></g>`;
  const edge = (x1, y1, x2, y2, active, label) =>
    `<path d="M${x1} ${y1} L${x2} ${y2}" stroke="${on(active)}" stroke-width="${active ? 2.4 : 1.4}" marker-end="url(#arr${active ? 'A' : ''})"/>
     ${label ? `<text x="${(x1 + x2) / 2 + (x2 > x1 ? 7 : -7)}" y="${(y1 + y2) / 2}" text-anchor="${x2 > x1 ? 'start' : 'end'}" font-size="10.5" fill="${active ? '#4f46e5' : '#94a3b8'}">${label}</text>` : ''}`;

  if (pat === 'notInterpretable') {
    return `<div class="rounded-lg border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800">Test quality is inadequate (grade F or only usable values), so the algorithm should not be applied. Coach the Subject and repeat.</div>`;
  }
  return `<svg viewBox="0 0 420 290" class="w-full" role="img" aria-label="Interpretation flowchart">
    <defs>
      <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#cbd5e1"/></marker>
      <marker id="arrA" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#4f46e5"/></marker>
    </defs>
    ${edge(210, 45, 110, 96, !obs, 'Yes')}
    ${edge(210, 45, 315, 96, obs, 'No')}
    ${edge(110, 130, 60, 198, fvcNormalNonObs, 'Yes')}
    ${edge(110, 130, 165, 198, fvcLowNonObs, 'No')}
    ${edge(315, 130, 265, 198, pat === 'obstruction', 'Yes')}
    ${edge(315, 130, 365, 198, pat === 'mixed', 'No')}
    ${box(210, 28, 174, ratioQ, true)}
    ${box(110, 113, 116, 'FVC ≥ LLN?', !obs)}
    ${box(315, 113, 116, 'FVC ≥ LLN?', obs)}
    ${box(60, 218, 102, isPrism ? 'PRISm' : 'Normal', fvcNormalNonObs)}
    ${box(165, 218, 96, 'Restriction?', fvcLowNonObs)}
    ${box(265, 218, 92, 'Obstruction', pat === 'obstruction')}
    ${box(365, 218, 92, 'Mixed?', pat === 'mixed')}
    <text x="60" y="252" text-anchor="middle" font-size="9.5" fill="${isPrism ? '#4f46e5' : '#64748b'}">${isPrism ? 'FEV₁ < LLN → TLC' : 'if FEV₁ ≥ LLN'}</text>
    <text x="165" y="252" text-anchor="middle" font-size="9.5" fill="#64748b">→ TLC to confirm</text>
    <text x="365" y="252" text-anchor="middle" font-size="9.5" fill="#64748b">→ TLC to confirm</text>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* B · Interpret This Case                                             */
/* ------------------------------------------------------------------ */

function randomSubject(presetId) {
  const sex = Math.random() < 0.5 ? 'male' : 'female';
  const age = presetId === 'copd' || presetId === 'ipf'
    ? Math.round(52 + Math.random() * 28)
    : Math.round(22 + Math.random() * 58);
  const heightCm = Math.round(sex === 'male' ? 160 + Math.random() * 24 : 150 + Math.random() * 20);
  const ethnicity = Math.random() < 0.6 ? 3 : Math.floor(Math.random() * ETHNIC_GROUPS.length);
  const bmi = presetId === 'obesity' ? 37 + Math.random() * 10 : 19.5 + Math.random() * 8.5;
  const weightKg = Math.min(200, Math.round(((heightCm / 100) ** 2) * bmi));
  return { age, sex, heightCm, weightKg, ethnicity };
}

function pickVignette(presetId) {
  const list = VIGNETTES[presetId] ?? VIGNETTES.normal;
  return list[Math.floor(Math.random() * list.length)];
}

function measureLoop(subject, refSet) {
  const curve = predictedLoop(subject, refSet);
  return { curve, m: measure(curve) };
}

function newCase() {
  const preset = PRESETS[Math.floor(Math.random() * PRESETS.length)];
  const subject = randomSubject(preset.id);
  const refSet = store.state.refSet;
  const session = generateCompleteSession(subject, settingsFromPreset(preset.id), { withPost: true, refSet });
  current = {
    session,
    preset,
    vignette: pickVignette(preset.id),
    answered: false,
    pred: measureLoop(subject, refSet),
    predRefSet: refSet,
  };
  renderCase();
  $('#tr-feedback', root).innerHTML = '';
}

function bestTrial(phase) {
  return phase?.trials.find((t) => t.id === phase.eval.bestTrialId);
}

function snapshotForm() {
  const form = $('#tr-form', root);
  if (!form) return {};
  const fd = new FormData(form);
  return Object.fromEntries(fd.entries());
}

function syncFormQualityState() {
  const form = $('#tr-form', root);
  if (!form) return;
  const q = form.querySelector('input[name="quality"]:checked')?.value;
  const notInterp = q === 'notInterpretable';
  for (const name of ['pattern', 'severity', 'bdr', 'uao']) {
    const fs = form.querySelector(`fieldset[data-group="${name}"]`);
    if (!fs) continue;
    fs.classList.toggle('opacity-45', notInterp);
    fs.querySelectorAll('input[type="radio"]').forEach((inp) => {
      inp.disabled = notInterp;
      inp.required = !notInterp;
    });
  }
  const hint = $('#tr-notinterp-note', root);
  if (hint) hint.hidden = !notInterp;
}

function renderCase({ preserveForm = null } = {}) {
  const { session } = current;
  const s = session.subject;
  const refSet = store.state.refSet;
  if (current.predRefSet !== refSet) {
    current.pred = measureLoop(s, refSet);
    current.predRefSet = refSet;
  }
  const { pred } = current;
  const ref = REFERENCE_SETS[refSet];
  const bmi = s.weightKg / (s.heightCm / 100) ** 2;
  const dMl = (x) => (x == null ? '—' : `${(x * 1000).toFixed(0)} mL`);

  $('#tr-case-head', root).innerHTML = `<p><b>Case:</b> ${s.age}-year-old ${s.sex}, ${s.heightCm} cm, ${s.weightKg} kg (BMI ${bmi.toFixed(1)})${
    ref.ethnic ? `, ${ETHNIC_GROUPS[s.ethnicity].label}` : ''} · ${ref.label}</p>
    <p class="mt-1 text-xs text-slate-500">
      <b>Pre:</b> FEV₁ ${gradeTag(session.pre.eval.fev1Grade)} FVC ${gradeTag(session.pre.eval.fvcGrade)}
      (${session.pre.eval.acceptableCount}/${session.pre.trials.length} acc, ΔFEV₁ ${dMl(session.pre.eval.fev1Diff)}, ΔFVC ${dMl(session.pre.eval.fvcDiff)})
      &nbsp;|&nbsp;
      <b>Post:</b> FEV₁ ${gradeTag(session.post.eval.fev1Grade)} FVC ${gradeTag(session.post.eval.fvcGrade)}
    </p>`;

  const vigEl = $('#tr-vignette', root);
  vigEl.innerHTML = `<b>Clinical vignette:</b> ${escapeHtml(current.vignette)}`;
  vigEl.hidden = blindMode;

  const fv = [];
  const vt = [];
  const pp = curvePoints(pred.curve, pred.m);
  fv.push(line('Predicted', pp.fv, COLORS.pred, { width: 1.5, dash: [5, 4], order: 10 }));
  vt.push(line('Predicted', pp.vt, COLORS.pred, { width: 1.5, dash: [5, 4], order: 10 }));
  const fvDots = predictedDots(pred.curve, pred.m, 'fv');
  const vtDots = predictedDots(pred.curve, pred.m, 'vt');
  if (fvDots) fv.push(fvDots);
  if (vtDots) vt.push(vtDots);

  for (const [ph, color] of [[session.pre, COLORS.pre], [session.post, COLORS.post]]) {
    const t = bestTrial(ph) ?? ph.trials.at(-1);
    if (!t) continue;
    const p = curvePoints(t.curve, t.m);
    fv.push(line(ph.bd ? 'Post' : 'Pre', p.fv, color, { width: 2.4, order: ph.bd ? 1 : 2 }));
    vt.push(line(ph.bd ? 'Post' : 'Pre', p.vt, color, { width: 2.4, order: ph.bd ? 1 : 2 }));
  }
  setData(caseFv, fv, { kind: 'fv' });
  setData(caseVt, vt, { kind: 'vt' });

  const pre = session.pre.eval.best ?? bestTrial(session.pre)?.m ?? session.pre.trials.at(-1).m;
  const post = session.post.eval.best ?? bestTrial(session.post)?.m ?? session.post.trials.at(-1).m;
  const c = compareAll(pre, s, refSet);
  const cp = compareAll(post, s, refSet);
  const legacy = store.state.standard === 'legacy';

  const rows = [
    ['FEV1', 'FEV₁ (L)', 2, 'L'],
    ['FVC', 'FVC (L)', 2, 'L'],
    ['FEV1FVC', 'FEV₁/FVC (%)', 1, 'pct'],
    ['FEF2575', 'FEF₂₅₋₇₅ (L/s)', 2, 'flow'],
    ['PEF', 'PEF (L/s)', 2, 'flow'],
    ['FEF50', 'FEF₅₀ (L/s)', 2, 'flow'],
    ['PIF', 'PIF (L/s)', 2, 'flow'],
  ];
  const valFmt = (x, k, d) => (x == null ? '—' : k === 'FEV1FVC' ? (x * 100).toFixed(d) : x.toFixed(d));
  const deltaCols = (k, kind) => {
    const a = c[k]?.measured;
    const b = cp[k]?.measured;
    if (a == null || b == null) return '<td class="num">—</td><td class="num">—</td>';
    const diff = b - a;
    if (kind === 'pct') {
      return `<td class="num">${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)} pp</td><td class="num">—</td>`;
    }
    const dStr = kind === 'L' ? `${diff >= 0 ? '+' : ''}${(diff * 1000).toFixed(0)} mL` : `${diff >= 0 ? '+' : ''}${diff.toFixed(2)}`;
    let pStr = '—';
    let cls = '';
    if (!legacy) {
      if (c[k]?.pred) {
        const ppChg = (diff / c[k].pred) * 100;
        pStr = `${ppChg >= 0 ? '+' : ''}${ppChg.toFixed(1)}%`;
        if ((k === 'FEV1' || k === 'FVC') && ppChg > 10) cls = 'font-bold text-emerald-700';
      }
    } else if (a > 0) {
      const pbChg = (diff / a) * 100;
      pStr = `${pbChg >= 0 ? '+' : ''}${pbChg.toFixed(1)}%`;
      if ((k === 'FEV1' || k === 'FVC') && pbChg >= 12 && diff >= 0.2) cls = 'font-bold text-emerald-700';
    }
    return `<td class="num">${dStr}</td><td class="num ${cls}">${pStr}</td>`;
  };

  $('#tr-table', root).innerHTML = `<thead><tr>
      <th>Parameter</th><th class="num">Pred</th><th class="num">LLN</th>
      <th class="num">Pre</th><th class="num">%Pred</th><th class="num">z</th>
      <th class="num">Post</th><th class="num">%Pred</th><th class="num">z</th>
      <th class="num">Δ</th><th class="num">${legacy ? 'Δ%Base' : 'Δ%Pred'}</th>
    </tr></thead>
    <tbody>
      ${rows.map(([k, label, d, kind]) => `<tr><td class="font-medium">${label}</td>
        <td class="num">${valFmt(c[k]?.pred, k, d)}</td><td class="num">${valFmt(c[k]?.lln, k, d)}</td>
        <td class="num font-semibold ${zClass(c[k]?.z)}">${valFmt(c[k]?.measured, k, d)}</td>
        <td class="num">${fmt(c[k]?.pctPred, 0)}</td><td class="num ${zClass(c[k]?.z)}">${fmt(c[k]?.z, 2)}</td>
        <td class="num font-semibold ${zClass(cp[k]?.z)}">${valFmt(cp[k]?.measured, k, d)}</td>
        <td class="num">${fmt(cp[k]?.pctPred, 0)}</td><td class="num ${zClass(cp[k]?.z)}">${fmt(cp[k]?.z, 2)}</td>
        ${deltaCols(k, kind)}</tr>`).join('')}
      <tr><td class="font-medium">FIF₅₀ (L/s)</td><td class="num">—</td><td class="num">—</td>
        <td class="num font-semibold">${fmt(pre.FIF50, 2)}</td><td class="num">—</td><td class="num">—</td>
        <td class="num font-semibold">${fmt(post.FIF50, 2)}</td><td class="num">—</td><td class="num">—</td>
        <td class="num">—</td><td class="num">—</td></tr>
    </tbody>`;

  const fefFif = pre.FIF50 > 0 ? pre.FEF50 / pre.FIF50 : null;
  $('#tr-table-note', root).innerHTML = `UAO indices (Pre): <b>FEF₅₀/FIF₅₀</b> = ${fmt(fefFif, 2)} (&gt; 1 extrathoracic, ≈ 1 fixed, &lt; 0.5 intrathoracic) · <b>Empey index</b> = ${fmt(pre.empey, 1)} (&gt; 10 suggests UAO) · <b>FET</b> = ${fmt(pre.FET, 1)} s · <b>BEV</b> = ${fmt(pre.BEV * 1000, 0)} mL.`;

  const radio = (name, value, label) => `<label class="flex cursor-pointer items-center gap-2 rounded-md border border-slate-200 px-2.5 py-1.5 text-sm hover:border-indigo-300 has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50">
    <input type="radio" name="${name}" value="${value}" required /> ${label}</label>`;
  const group = (n, title, name, options) => `<fieldset data-group="${name}"><legend class="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">${n}. ${title}</legend>
    <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">${options.map(([v, l]) => radio(name, v, l)).join('')}</div></fieldset>`;

  const patternChoices = Object.entries(PATTERN_LABELS).filter(([k]) => k !== 'notInterpretable');
  $('#tr-form', root).innerHTML = `
    ${group(1, 'Test quality', 'quality', [['adequate', 'Adequate (grades A–C)'], ['caution', 'Interpret with caution (D/E/U)'], ['notInterpretable', 'Not interpretable (F)']])}
    <p id="tr-notinterp-note" class="rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800" hidden>Grade F / unusable test: do not interpret pattern, severity, BDR, or loop shape — submit directly.</p>
    ${group(2, 'Pattern', 'pattern', patternChoices)}
    ${group(3, `Severity (${legacy ? 'FEV₁ % pred' : 'FEV₁ z-score'})`, 'severity', [['none', 'Not applicable / normal'], ['mild', 'Mild'], ['moderate', 'Moderate'], ['severe', 'Severe'], ...(legacy ? [['very severe', 'Very severe']] : [])])}
    ${group(4, `Bronchodilator response (${legacy ? '≥12% & ≥200 mL' : '>10% pred'})`, 'bdr', [['positive', 'Positive'], ['negative', 'Not significant']])}
    ${group(5, 'Flow–volume loop shape', 'uao', Object.entries(UAO_LABELS))}
    <button type="submit" class="btn-primary w-full">Check my interpretation</button>`;

  if (preserveForm) {
    for (const [name, val] of Object.entries(preserveForm)) {
      const inp = $(`#tr-form input[name="${name}"][value="${val}"]`, root);
      if (inp) inp.checked = true;
    }
  }
  syncFormQualityState();
}

function gradeCase({ rescoreOnly = false } = {}) {
  const form = new FormData($('#tr-form', root));
  const r = interpretSession(current.session, opts());
  const expected = {
    quality: r.quality.notInterp ? 'notInterpretable' : r.quality.caution ? 'caution' : 'adequate',
    pattern: r.pattern,
    severity: r.severity ?? 'none',
    bdr: r.bdr.positive ? 'positive' : 'negative',
    uao: r.uao,
  };
  const labels = {
    quality: { adequate: 'Adequate', caution: 'Interpret with caution', notInterpretable: 'Not interpretable' },
    pattern: PATTERN_LABELS,
    severity: { none: 'Not applicable', mild: 'Mild', moderate: 'Moderate', severe: 'Severe', 'very severe': 'Very severe' },
    bdr: { positive: 'Positive', negative: 'Not significant' },
    uao: UAO_LABELS,
  };
  const why = {
    quality: r.steps.find((x) => x.id === 'quality')?.detail,
    pattern: [r.steps.find((x) => x.id === 'ratio')?.detail, r.steps.find((x) => x.id === 'fvc')?.detail].filter(Boolean).join(' '),
    severity: r.steps.find((x) => x.id === 'severity')?.detail ?? 'Severity is graded only when the pattern is abnormal.',
    bdr: r.steps.find((x) => x.id === 'bdr')?.detail ?? 'Not assessable when the test is not interpretable.',
    uao: r.steps.find((x) => x.id === 'uao')?.detail ?? 'Not assessable when the test is not interpretable.',
  };
  const titles = { quality: 'Test quality', pattern: 'Pattern', severity: 'Severity', bdr: 'Bronchodilator response', uao: 'Loop shape' };
  const keys = r.quality.notInterp ? ['quality'] : Object.keys(expected);
  let correct = 0;
  const items = keys.map((k) => {
    const ok = form.get(k) === expected[k];
    if (ok) correct++;
    return `<li class="rounded-lg border p-3 ${ok ? STATUS_CLS.normal : STATUS_CLS.abnormal}">
      <p class="text-sm"><b>${ok ? '✓' : '✗'} ${titles[k]}:</b> ${ok ? '' : `you said “${escapeHtml(labels[k][form.get(k)] ?? '—')}”; `}answer <b>${escapeHtml(labels[k][expected[k]])}</b></p>
      <p class="mt-1 text-xs text-slate-600">${why[k] ?? ''}</p></li>`;
  });
  if (!current.answered && !rescoreOnly) {
    score.correct += correct;
    score.total += keys.length;
    score.cases += 1;
    current.answered = true;
    saveScore();
  }
  $('#tr-feedback', root).innerHTML = `
    <div class="rounded-xl border border-indigo-200 bg-white p-4">
      <p class="text-sm font-semibold text-slate-800">${correct}/${keys.length} correct · Preset was <span class="text-indigo-700">${current.preset.label}</span></p>
      <ul class="mt-3 grid gap-2 md:grid-cols-2">${items.join('')}</ul>
      <div class="callout-std mt-3"><b>Model interpretation:</b> ${escapeHtml(r.summary)}</div>
    </div>`;
}

function saveScore() {
  try {
    localStorage.setItem('pft-sim-score', JSON.stringify(score));
  } catch {
    /* storage unavailable */
  }
  if (root) $('#tr-score', root).textContent = `Score ${score.correct}/${score.total} · ${score.cases} cases`;
}
