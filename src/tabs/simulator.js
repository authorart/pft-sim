/**
 * Tab 4 — Interactive Spirometry Simulator.
 * Left: Subject, reference set, Preset chips, core & advanced physiology controls (including UAO).
 * Right: Trial controls (with artefact injection & FVL anchor toggle), animated FVL/V–T charts,
 * Trial list, ATS/ERS 2019 QC, Pre/Post-BD Results (ERS/ATS 2022 & Legacy), and static lung volumes.
 */
import { store } from '../state.js';
import { PRESETS, presetById, settingsFromPreset } from '../core/presets.js';
import { ETHNIC_GROUPS, REFERENCE_SETS } from '../core/reference.js';
import { simulateManoeuvre, predictedLoop } from '../core/model.js';
import { measure } from '../core/measure.js';
import { runTrial, autoRun, giveBronchodilator, setTrialIncluded, MAX_TRIALS } from '../core/session.js';
import { compareAll, interpretSession, assessBdr, REPORT_PARAMS } from '../core/interpret.js';
import { createFvChart, createVtChart, setData, line, curvePoints, predictedDots, vtAnnotations, fvAnnotations, COLORS } from '../ui/charts.js';
import { $, $$, fmt, fmtParam, zClass, statusTag, gradeTag, escapeHtml, artefactLabel } from '../ui/dom.js';

let root;
let fvChart;
let vtChart;
let animating = false;
let skipRequested = false;
let cancelAnimation = false;
let coachTimer = null;
let rafId = null;
let pendingPhysioReset = false;
const predCache = new Map();

const TRIAL_MODES = [
  ['auto', 'Realistic (preset fault odds)'],
  ['clean', 'Clean manoeuvre (no faults)'],
  ['slowStart', 'Inject: Slow start (high BEV)'],
  ['cough', 'Inject: Cough (< 1 s)'],
  ['earlyTermination', 'Inject: Early termination'],
  ['submaxEffort', 'Inject: Submaximal effort'],
  ['submaxInspiration', 'Inject: Submaximal inspiration'],
  ['glotticClosure', 'Inject: Glottic closure'],
  ['leak', 'Inject: Lip / mouthpiece leak'],
  ['extraBreath', 'Inject: Extra breath'],
  ['obstructedMouthpiece', 'Inject: Obstructed mouthpiece'],
];

const UAO_MODES = [
  ['none', 'None'],
  ['fixed', 'Fixed'],
  ['veo', 'Var. Extra'],
  ['vio', 'Var. Intra'],
];

function predicted(subject, refSet) {
  const key = `${subject.age}|${subject.sex}|${subject.heightCm}|${subject.ethnicity}|${refSet}`;
  if (!predCache.has(key)) {
    const curve = predictedLoop(subject, refSet);
    predCache.set(key, { curve, m: measure(curve) });
  }
  return predCache.get(key);
}

/** Resolve effective advanced parameter value (settings override ?? preset hidden default). */
function effParam(settings, key) {
  if (settings[key] !== undefined) return settings[key];
  return presetById(settings.presetId).hidden[key];
}

function uaoModeOf(settings) {
  const expCap = effParam(settings, 'expCap');
  const inspCap = effParam(settings, 'inspCap');
  if (expCap != null && inspCap != null) return 'fixed';
  if (inspCap != null) return 'veo';
  if (expCap != null) return 'vio';
  return 'none';
}

function uaoCapOf(settings) {
  const expCap = effParam(settings, 'expCap');
  const inspCap = effParam(settings, 'inspCap');
  return expCap ?? inspCap ?? 0.32;
}

/** Ideal (noise-free) manoeuvre for the current physiology, shown before any Trial is run. */
function previewTrial() {
  const { session } = store.state;
  const phase = session[store.state.phase] ?? session.pre;
  const curve = simulateManoeuvre(phase.mech, {});
  return { curve, m: measure(curve) };
}

export function mount(el) {
  root = el;
  el.innerHTML = template();
  fvChart = createFvChart($('#sim-fv', el));
  vtChart = createVtChart($('#sim-vt', el));
  bindControls();
  syncControls();
  renderSession();
  store.on('session', () => {
    pendingPhysioReset = false;
    updatePendingBanner();
    if (!animating) renderSession();
  });
  store.on('options', () => {
    syncControls();
    if (!animating) renderSession();
  });
}

export function onShow() {
  syncControls();
  renderSession();
}

export function onHide() {
  if (animating) {
    cancelAnimation = true;
    skipRequested = true;
    if (rafId != null) cancelAnimationFrame(rafId);
  }
  if (coachTimer != null) {
    clearTimeout(coachTimer);
    coachTimer = null;
  }
}

/* ------------------------------------------------------------------ */
/* Template                                                            */
/* ------------------------------------------------------------------ */

function template() {
  const ethnicOptions = ETHNIC_GROUPS.map((g) => `<option value="${g.id}">${g.label}</option>`).join('');
  const refOptions = Object.values(REFERENCE_SETS).map((r) => `<option value="${r.id}">${r.label}</option>`).join('');
  const chips = PRESETS.map((p) => `<button class="chip" data-preset="${p.id}" aria-pressed="false">${p.short}</button>`).join('');
  const trialModeOptions = TRIAL_MODES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  const uaoButtons = UAO_MODES.map(([v, l]) => `<button type="button" data-uao="${v}" class="flex-1">${l}</button>`).join('');

  return `
  <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h2 class="h2">Interactive Spirometry Simulator</h2>
      <p class="lead">Choose a Subject and a Preset, dial lung mechanics or UAO, and run Trials as a technician would. Each Trial is graded against ATS/ERS 2019 criteria.</p>
    </div>
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <div class="seg" id="sim-std" title="Interpretation & BDR standard">
        <button data-std="ers2022">ERS/ATS 2022</button><button data-std="legacy">Legacy 2005</button>
      </div>
      <span class="tag-std">Ref: <span id="sim-ref-label" class="ml-1"></span></span>
      <span class="tag-std">QC: ATS/ERS 2019</span>
    </div>
  </div>

  <div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
    <aside id="sim-settings" class="order-2 space-y-4 lg:order-1 lg:col-span-4">
      <div class="card card-pad">
        <h3 class="card-title mb-3">Subject</h3>
        <div class="grid grid-cols-2 gap-3">
          <label class="col-span-1"><span class="field-label">Age (years)</span>
            <input id="in-age" type="number" min="18" max="90" step="1" class="input" /></label>
          <div class="col-span-1"><span class="field-label">Sex (biological)</span>
            <div class="seg w-full" id="in-sex">
              <button data-sex="male" class="flex-1">Male</button><button data-sex="female" class="flex-1">Female</button>
            </div></div>
          <label><span class="field-label">Height (cm)</span>
            <input id="in-height" type="number" min="130" max="210" step="1" class="input" /></label>
          <label><span class="field-label">Weight (kg)</span>
            <input id="in-weight" type="number" min="30" max="200" step="1" class="input" /></label>
          <label class="col-span-2"><span class="field-label">Reference equations</span>
            <select id="in-ref" class="input">${refOptions}</select></label>
          <label class="col-span-2"><span class="field-label">GLI-2012 ethnic group</span>
            <select id="in-eth" class="input">${ethnicOptions}</select></label>
        </div>
        <p id="sim-subject-note" class="mt-2 text-xs text-slate-500"></p>
      </div>

      <div class="card card-pad">
        <h3 class="card-title mb-3">Preset</h3>
        <div class="flex flex-wrap gap-1.5" id="sim-presets">${chips}</div>
        <div class="mt-3 rounded-lg bg-slate-50 p-3">
          <p class="text-sm font-semibold text-slate-800"><span id="sim-preset-name"></span> <span id="sim-modified" class="tag-warn ml-1" hidden>modified</span></p>
          <p id="sim-preset-desc" class="mt-1 text-xs leading-relaxed text-slate-600"></p>
          <p class="mt-2 text-xs text-slate-500">Expected: <span id="sim-preset-expected" class="font-medium text-slate-700"></span></p>
        </div>
      </div>

      <div class="card card-pad">
        <div class="mb-3 flex items-center justify-between">
          <h3 class="card-title">Physiology &amp; Mechanics</h3>
          <button id="sim-reset-sliders" class="btn-ghost px-2 py-1 text-xs">Reset to Preset</button>
        </div>
        ${slider('effort', 'Effort', 20, 100, 1, '%', 'Muscle drive & coaching. Low effort → rounded PEF, slow start, early stop.')}
        ${slider('raw', 'Airway resistance (Raw)', 0.5, 4, 0.05, '×', 'Higher Raw → lower flows & FEV₁/FVC, concave limb, gas trapping.')}
        ${slider('est', 'Lung elastance (Est)', 0.3, 3, 0.05, '×', 'High Est (fibrosis) → small FVC, high ratio. Low Est (emphysema) → recoil loss, collapse, hyperinflation.')}

        <details id="sim-adv-details" class="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
          <summary class="cursor-pointer select-none text-xs font-semibold text-slate-700">Advanced mechanics &amp; upper airway (UAO)</summary>
          <div class="mt-3 space-y-1">
            ${slider('hetero', 'Airway heterogeneity (scoop)', 0, 0.6, 0.02, '', 'Slow-compartment fraction → mid-to-late expiratory scooping.')}
            ${slider('vcScale', 'Chest-wall / volume scale', 0.45, 1.15, 0.02, '×', 'Extrapulmonary restriction (kyphoscoliosis, obesity, diaphragm) independent of lung stiffness.')}
            ${slider('muscle', 'Respiratory muscle strength', 0.35, 1.15, 0.05, '×', 'Low neuromuscular strength → blunted PEF and reduced VC.')}
            ${slider('reversibility', 'Bronchodilator reversibility', 0, 100, 5, '%', 'Fraction of excess Raw / heterogeneity relieved by salbutamol.')}
            <div class="pt-1">
              <span class="field-label">Upper-airway obstruction (UAO)</span>
              <div class="seg w-full text-[11px]" id="in-uao-mode">${uaoButtons}</div>
            </div>
            <div id="uao-cap-wrap" class="pt-2">
              ${slider('uaoCap', 'UAO flow ceiling (% pred PEF)', 18, 60, 2, '%', 'Tighter central airway lumen produces a lower flat plateau.')}
            </div>
          </div>
        </details>

        <div id="sim-pending-reset" class="callout-warn mt-3 flex items-center justify-between gap-2 text-xs" hidden>
          <span>Mechanics changed while Trials exist.</span>
          <button id="btn-apply-physio" type="button" class="btn-primary shrink-0 px-2.5 py-1 text-xs">Apply &amp; New Session</button>
        </div>
        <p class="mt-2 text-[11px] text-slate-500">Before Trials are run, sliders update the preview curve live.</p>
      </div>
    </aside>

    <div class="order-1 space-y-4 lg:order-2 lg:col-span-8">
      <div class="card card-pad">
        <div class="flex flex-wrap items-center gap-2">
          <div class="seg" id="sim-phase">
            <button data-phase="pre">Pre</button><button data-phase="post">Post-BD</button>
          </div>
          <button id="btn-run" class="btn-primary">▶ Run Trial</button>
          <button id="btn-auto" class="btn-secondary" title="Run Trials until 3 acceptable & repeatable (max 8), without animation">Auto Session</button>
          <button id="btn-bd" class="btn-post" title="Salbutamol 400 µg via spacer, wait 15 minutes">Give bronchodilator</button>
          <button id="btn-new" class="btn-ghost">↺ New Session</button>
          <button id="btn-settings" class="btn-ghost lg:hidden">Subject &amp; Preset ↓</button>
        </div>
        <div class="mt-2.5 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-2.5 text-xs text-slate-600">
          <label class="flex items-center gap-1.5">
            <span class="font-medium text-slate-500">Next Trial:</span>
            <select id="in-trial-mode" class="input w-auto py-1 text-xs">${trialModeOptions}</select>
          </label>
          <div class="flex items-center gap-1.5">
            <span class="font-medium text-slate-500">FVL X-axis:</span>
            <div class="seg text-[11px]" id="sim-anchor">
              <button type="button" data-anchor="exhaled">Exhaled (0→FVC)</button>
              <button type="button" data-anchor="tlc">TLC-anchored</button>
            </div>
          </div>
          <div class="ml-auto flex items-center gap-2">
            <label class="flex cursor-pointer items-center gap-1"><input id="in-animate" type="checkbox" /> Animate</label>
            <select id="in-speed" class="input w-auto py-1 text-xs">
              <option value="1">1×</option><option value="2">2×</option><option value="4">4×</option>
            </select>
          </div>
        </div>
        <div id="sim-phase-steps" class="mt-2.5 grid grid-cols-3 gap-2 text-center text-[11px]">
          <div data-step="1" class="rounded-md border border-slate-200 px-2 py-1.5 text-slate-500">① Maximal inspiration</div>
          <div data-step="2" class="rounded-md border border-slate-200 px-2 py-1.5 text-slate-500">② Blast out</div>
          <div data-step="3" class="rounded-md border border-slate-200 px-2 py-1.5 text-slate-500">③ Sustain → plateau, then inspire</div>
        </div>
      </div>

      <div class="card card-pad relative">
        <div class="grid grid-cols-1 gap-4 md:grid-cols-5">
          <div class="md:col-span-2">
            <p class="mb-1 text-xs font-semibold text-slate-600">Flow–Volume loop <span class="font-normal text-slate-400">(ATS 2:1)</span></p>
            <div class="chart-fv relative h-80"><canvas id="sim-fv" aria-label="Flow-volume loop"></canvas></div>
          </div>
          <div class="md:col-span-3">
            <p class="mb-1 text-xs font-semibold text-slate-600">Volume–Time curve</p>
            <div class="chart-vt relative h-80"><canvas id="sim-vt" aria-label="Volume-time curve"></canvas></div>
          </div>
        </div>
        <div id="sim-coach" class="coach pointer-events-none absolute left-1/2 top-6 -translate-x-1/2 rounded-full bg-indigo-600 px-5 py-2 text-lg font-bold text-white opacity-0 shadow-lg"></div>
        <button id="btn-skip" class="btn-secondary absolute bottom-3 right-3 px-2 py-1 text-xs" hidden>Skip ⏭</button>
        <p id="sim-chart-note" class="mt-2 text-xs text-slate-500"></p>
      </div>

      <div class="card card-pad">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 class="card-title">Trials <span id="sim-trial-count" class="normal-case text-slate-400"></span></h3>
          <div id="sim-grades" class="flex flex-wrap items-center gap-3 text-xs"></div>
        </div>
        <div class="overflow-x-auto"><table class="tbl" id="sim-trials"></table></div>
        <div id="sim-trial-detail" class="mt-3"></div>
      </div>

      <div class="card card-pad">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 class="card-title">Results <span class="normal-case text-slate-400">· Best values (ATS/ERS 2019)</span></h3>
          <div class="flex flex-wrap items-center gap-2">
            <span id="sim-bdr-badge"></span>
            <span id="sim-results-src" class="text-xs text-slate-500"></span>
          </div>
        </div>
        <div class="overflow-x-auto"><table class="tbl" id="sim-results"></table></div>
        <p id="sim-results-foot" class="mt-2 text-[11px] text-slate-500"></p>
        <div id="sim-quick" class="mt-3"></div>
      </div>

      <div class="card card-pad">
        <h3 class="card-title mb-2">Static lung volumes <span class="normal-case text-slate-400">· illustrative (body plethysmography)</span></h3>
        <div id="sim-volumes"></div>
      </div>
    </div>
  </div>`;
}

function slider(id, label, min, max, step, unit, help) {
  return `
  <div class="mb-2.5">
    <div class="flex items-baseline justify-between">
      <label for="sl-${id}" class="text-xs font-medium text-slate-700">${label}</label>
      <span id="val-${id}" class="font-mono text-xs font-semibold text-indigo-700"></span>
    </div>
    <input id="sl-${id}" type="range" min="${min}" max="${max}" step="${step}" data-unit="${unit}" class="w-full" />
    <p class="text-[11px] leading-snug text-slate-500">${help}</p>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

function hasAnyTrials() {
  const sess = store.state.session;
  return sess.pre.trials.length > 0 || (sess.post?.trials.length ?? 0) > 0;
}

function applyPhysiologyPatch(patch) {
  if (hasAnyTrials()) {
    store.setSettings(patch, { reset: false });
    pendingPhysioReset = true;
    updatePendingBanner();
  } else {
    store.setSettings(patch, { reset: true });
  }
  $('#sim-modified', root).hidden = !store.state.settings.modified;
}

function updatePendingBanner() {
  if (!root) return;
  const el = $('#sim-pending-reset', root);
  if (el) el.hidden = !pendingPhysioReset;
}

function bindControls() {
  const s = store.state;
  const num = (id, key, lo, hi) => {
    $(id, root).addEventListener('change', (e) => {
      const v = Math.min(hi, Math.max(lo, Math.round(+e.target.value || lo)));
      e.target.value = v;
      store.setSubject({ [key]: v });
    });
  };
  num('#in-age', 'age', 18, 90);
  num('#in-height', 'heightCm', 130, 210);
  num('#in-weight', 'weightKg', 30, 200);
  $('#in-sex', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-sex]');
    if (b) {
      store.setSubject({ sex: b.dataset.sex });
      syncControls();
    }
  });
  $('#in-eth', root).addEventListener('change', (e) => store.setSubject({ ethnicity: +e.target.value }));
  $('#in-ref', root).addEventListener('change', (e) => {
    store.setOption('refSet', e.target.value);
  });
  $('#sim-std', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-std]');
    if (b) store.setOption('standard', b.dataset.std);
  });

  $('#sim-presets', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (!b) return;
    pendingPhysioReset = false;
    store.setSettings(settingsFromPreset(b.dataset.preset), { fromPreset: true });
    syncControls();
  });
  $('#sim-reset-sliders', root).addEventListener('click', () => {
    pendingPhysioReset = false;
    store.setSettings(settingsFromPreset(s.settings.presetId), { fromPreset: true });
    syncControls();
  });
  $('#btn-apply-physio', root).addEventListener('click', () => {
    pendingPhysioReset = false;
    store.resetSession();
  });

  // Core + advanced numeric sliders
  for (const id of ['effort', 'raw', 'est', 'hetero', 'vcScale', 'muscle', 'reversibility']) {
    const el = $(`#sl-${id}`, root);
    el.addEventListener('input', () => {
      updateSliderLabel(id);
      const val = id === 'reversibility' ? +el.value / 100 : +el.value;
      applyPhysiologyPatch({ [id]: val });
    });
  }

  // UAO mode + flow ceiling
  const applyUao = (mode, capFrac) => {
    const expCap = mode === 'fixed' || mode === 'vio' ? capFrac : null;
    const inspCap = mode === 'fixed' || mode === 'veo' ? capFrac : null;
    applyPhysiologyPatch({ expCap, inspCap });
    syncUaoUi();
  };
  $('#in-uao-mode', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-uao]');
    if (!b) return;
    const capFrac = +$('#sl-uaoCap', root).value / 100;
    applyUao(b.dataset.uao, capFrac);
  });
  $('#sl-uaoCap', root).addEventListener('input', () => {
    updateSliderLabel('uaoCap');
    const mode = uaoModeOf(store.state.settings);
    if (mode !== 'none') applyUao(mode, +$('#sl-uaoCap', root).value / 100);
  });

  $('#sim-phase', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-phase]');
    if (!b || animating) return;
    if (b.dataset.phase === 'post' && !s.session.post) return;
    s.phase = b.dataset.phase;
    s.selectedTrialId = null;
    renderSession();
  });
  $('#sim-anchor', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-anchor]');
    if (!b) return;
    store.setOption('fvlAnchor', b.dataset.anchor);
  });
  $('#in-trial-mode', root).addEventListener('change', (e) => {
    s.nextTrialMode = e.target.value;
  });

  $('#btn-run', root).addEventListener('click', onRunTrial);
  $('#btn-auto', root).addEventListener('click', () => {
    if (pendingPhysioReset) store.resetSession();
    autoRun(store.state.session, store.state.phase);
    store.state.selectedTrialId = null;
    store.touchSession();
  });
  $('#btn-bd', root).addEventListener('click', () => {
    giveBronchodilator(s.session);
    s.phase = 'post';
    s.selectedTrialId = null;
    store.touchSession();
  });
  $('#btn-new', root).addEventListener('click', () => {
    pendingPhysioReset = false;
    store.resetSession();
  });
  $('#btn-settings', root).addEventListener('click', () => $('#sim-settings', root).scrollIntoView({ behavior: 'smooth', block: 'start' }));
  $('#in-animate', root).addEventListener('change', (e) => (s.animate = e.target.checked));
  $('#in-speed', root).addEventListener('change', (e) => (s.speed = +e.target.value));
  $('#btn-skip', root).addEventListener('click', () => (skipRequested = true));

  $('#sim-trials', root).addEventListener('click', (e) => {
    const cb = e.target.closest('input[data-include]');
    if (cb) {
      setTrialIncluded(s.session, s.phase, cb.dataset.include, cb.checked);
      store.touchSession();
      return;
    }
    const row = e.target.closest('tr[data-trial]');
    if (row) {
      s.selectedTrialId = row.dataset.trial;
      renderSession();
    }
  });
}

function updateSliderLabel(id) {
  const el = $(`#sl-${id}`, root);
  const v = +el.value;
  const target = $(`#val-${id}`, root);
  if (id === 'effort' || id === 'reversibility' || id === 'uaoCap') target.textContent = `${v.toFixed(0)} %`;
  else if (id === 'hetero') target.textContent = v.toFixed(2);
  else target.textContent = `${v.toFixed(2)} ×`;
}

function syncUaoUi() {
  const mode = uaoModeOf(store.state.settings);
  $$('#in-uao-mode button', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.uao === mode)));
  const capWrap = $('#uao-cap-wrap', root);
  if (capWrap) capWrap.hidden = mode === 'none';
  $('#sl-uaoCap', root).value = Math.round(uaoCapOf(store.state.settings) * 100);
  updateSliderLabel('uaoCap');
}

function syncControls() {
  if (!root) return;
  const s = store.state;
  $('#in-age', root).value = s.subject.age;
  $('#in-height', root).value = s.subject.heightCm;
  $('#in-weight', root).value = s.subject.weightKg;
  $$('#in-sex button', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sex === s.subject.sex)));
  $$('#sim-std button', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.std === s.standard)));
  $$('#sim-anchor button', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.anchor === s.fvlAnchor)));
  $('#in-ref', root).value = s.refSet;
  const eth = $('#in-eth', root);
  eth.value = s.subject.ethnicity;
  eth.disabled = !REFERENCE_SETS[s.refSet].ethnic;
  $('#sim-ref-label', root).textContent = REFERENCE_SETS[s.refSet].label;
  const bmi = s.subject.weightKg / (s.subject.heightCm / 100) ** 2;
  $('#sim-subject-note', root).textContent = `BMI ${bmi.toFixed(1)} kg/m²${
    REFERENCE_SETS[s.refSet].ethnic ? '' : ' · GLI Global is race-neutral: ethnic group is ignored for reference values.'}`;

  const p = presetById(s.settings.presetId);
  $$('#sim-presets .chip', root).forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.preset === p.id)));
  $('#sim-preset-name', root).textContent = p.label;
  $('#sim-preset-desc', root).textContent = p.description;
  $('#sim-preset-expected', root).textContent = p.expected;
  $('#sim-modified', root).hidden = !s.settings.modified;

  for (const id of ['effort', 'raw', 'est']) {
    $(`#sl-${id}`, root).value = s.settings[id];
    updateSliderLabel(id);
  }
  $('#sl-hetero', root).value = effParam(s.settings, 'hetero');
  updateSliderLabel('hetero');
  $('#sl-vcScale', root).value = effParam(s.settings, 'vcScale');
  updateSliderLabel('vcScale');
  $('#sl-muscle', root).value = effParam(s.settings, 'muscle');
  updateSliderLabel('muscle');
  $('#sl-reversibility', root).value = Math.round(effParam(s.settings, 'reversibility') * 100);
  updateSliderLabel('reversibility');
  syncUaoUi();
  updatePendingBanner();

  $('#in-trial-mode', root).value = s.nextTrialMode;
  $('#in-animate', root).checked = s.animate;
  $('#in-speed', root).value = String(s.speed);
}

/* ------------------------------------------------------------------ */
/* Running Trials (with animation)                                     */
/* ------------------------------------------------------------------ */

async function onRunTrial() {
  const s = store.state;
  if (animating) return;
  if (pendingPhysioReset) {
    pendingPhysioReset = false;
    store.resetSession();
  }
  const mode = s.nextTrialMode;
  const runOpts = mode === 'auto'
    ? {}
    : mode === 'clean'
      ? { clean: true }
      : { clean: true, artefacts: { [mode]: mode === 'glotticClosure' ? 'early' : true } };
  const trial = runTrial(s.session, s.phase, runOpts);
  if (!trial) return;
  s.selectedTrialId = trial.id;
  if (s.animate) await animateTrial(trial);
  store.touchSession();
}

function setCoach(text, color = 'bg-indigo-600', pulse = false) {
  if (!root) return;
  const c = $('#sim-coach', root);
  c.textContent = text;
  c.className = `coach pointer-events-none absolute left-1/2 top-6 -translate-x-1/2 rounded-full px-5 py-2 text-lg font-bold text-white shadow-lg ${color} ${text ? 'opacity-100' : 'opacity-0'} ${pulse ? 'pulse' : ''}`;
}

function setStep(n) {
  if (!root) return;
  $$('#sim-phase-steps [data-step]', root).forEach((d) => {
    const on = +d.dataset.step === n;
    d.className = `rounded-md border px-2 py-1.5 ${on ? 'border-indigo-500 bg-indigo-50 font-semibold text-indigo-700' : 'border-slate-200 text-slate-500'}`;
  });
}

function animateTrial(trial) {
  if (coachTimer != null) {
    clearTimeout(coachTimer);
    coachTimer = null;
  }
  animating = true;
  skipRequested = false;
  cancelAnimation = false;
  setButtonsDisabled(true);
  $('#btn-skip', root).hidden = false;
  const s = store.state;
  const pred = predicted(s.subject, s.refSet);
  const bounds = fixedBounds(pred, trial);
  const leadIn = 0.9; // seconds of real time for "breathe in" cue
  const inspEnd = trial.curve.insp?.t?.at(-1);
  const total = (Number.isFinite(inspEnd) && inspEnd > trial.curve.endTime ? inspEnd : trial.curve.endTime + 1.25) + 0.05;
  const blastUntil = (trial.m.t0 ?? 0) + 1.0;
  const start = performance.now();
  const color = trial.phase === 'post' ? COLORS.post : COLORS.pre;

  return new Promise((resolve) => {
    const finish = () => {
      if (!cancelAnimation) {
        const ok = trial.qc.fev1 === 'acceptable' && trial.qc.fvc === 'acceptable';
        setCoach(ok ? '✓ Acceptable Trial' : `✗ ${trial.qc.reasons[0] ?? 'Check Trial'}`, ok ? 'bg-emerald-600' : 'bg-rose-600');
        coachTimer = setTimeout(() => {
          setCoach('');
          coachTimer = null;
        }, 1500);
      } else {
        setCoach('');
      }
      setStep(0);
      animating = false;
      rafId = null;
      $('#btn-skip', root).hidden = true;
      setButtonsDisabled(false);
      resolve();
    };

    const frame = (now) => {
      const real = (now - start) / 1000;
      let tm = (real - leadIn) * s.speed;
      if (skipRequested || cancelAnimation) tm = total;
      if (real < leadIn && !skipRequested && !cancelAnimation) {
        setCoach('Breathe in — all the way!', 'bg-indigo-600');
        setStep(1);
        tm = -1;
      } else if (tm < blastUntil) {
        setCoach('BLAST out!', 'bg-rose-600', true);
        setStep(2);
      } else if (tm < trial.curve.endTime) {
        setCoach('Keep going… keep pushing!', 'bg-amber-600', true);
        setStep(3);
      } else if (tm < total) {
        setCoach('Big breath IN!', 'bg-emerald-600');
        setStep(3);
      }
      if (!cancelAnimation) {
        const pts = curvePoints(trial.curve, trial.m, tm, { anchor: s.fvlAnchor });
        drawCharts({ pred, live: { pts, color, bounds } });
      }
      if (tm >= total) {
        finish();
        return;
      }
      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
  });
}

function setButtonsDisabled(disabled) {
  for (const id of ['#btn-run', '#btn-auto', '#btn-bd', '#btn-new']) $(id, root).disabled = disabled;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function currentPhase() {
  const s = store.state;
  if (s.phase === 'post' && !s.session.post) s.phase = 'pre';
  return s.session[s.phase];
}

function selectedTrial() {
  const s = store.state;
  const phase = currentPhase();
  const id = s.selectedTrialId ?? phase.eval.bestTrialId;
  return phase.trials.find((t) => t.id === id) ?? phase.trials[phase.trials.length - 1] ?? null;
}

/** Draw charts: predicted overlay + reference dots, faint trials, Pre/Post comparison, highlighted trial. */
function drawCharts({ pred, live } = {}) {
  const s = store.state;
  pred ??= predicted(s.subject, s.refSet);
  const phase = currentPhase();
  const anchor = s.fvlAnchor;
  const useTlc = anchor === 'tlc';
  const fvSets = [];
  const vtSets = [];

  const predPts = curvePoints(pred.curve, pred.m, Infinity, { anchor });
  fvSets.push(line('Predicted', predPts.fv, COLORS.pred, { width: 1.5, dash: [5, 4], order: 10 }));
  vtSets.push(line('Predicted', predPts.vt, COLORS.pred, { width: 1.5, dash: [5, 4], order: 10 }));

  const fvDots = predictedDots(pred.curve, pred.m, 'fv', { anchor });
  const vtDots = predictedDots(pred.curve, pred.m, 'vt');
  if (fvDots) fvSets.push(fvDots);
  if (vtDots) vtSets.push(vtDots);

  const faint = s.phase === 'post' ? COLORS.faintPost : COLORS.faintPre;
  const unaccColor = COLORS.unacceptable;
  const sel = live ? null : selectedTrial();
  for (const t of phase.trials) {
    if (!t.included || t === sel) continue;
    const p = curvePoints(t.curve, t.m, Infinity, { anchor });
    const isOk = t.qc.fev1 === 'acceptable' && t.qc.fvc === 'acceptable';
    const c = isOk ? faint : unaccColor;
    const dash = isOk ? [] : [3, 3];
    fvSets.push(line(`Trial ${t.number}`, p.fv, c, { width: 1.1, dash, order: 5, hideLegend: true }));
    vtSets.push(line(`Trial ${t.number}`, p.vt, c, { width: 1.1, dash, order: 5, hideLegend: true }));
  }

  // Show the other phase's best Trial for Pre/Post comparison
  const other = s.phase === 'post' ? s.session.pre : s.session.post;
  const otherBest = other?.trials.find((t) => t.id === other.eval.bestTrialId);
  if (otherBest) {
    const p = curvePoints(otherBest.curve, otherBest.m, Infinity, { anchor });
    const c = s.phase === 'post' ? COLORS.pre : COLORS.post;
    const lbl = s.phase === 'post' ? 'Pre best' : 'Post best';
    fvSets.push(line(lbl, p.fv, c, { width: 1.9, order: 3 }));
    vtSets.push(line(lbl, p.vt, c, { width: 1.9, order: 3 }));
  }

  const color = s.phase === 'post' ? COLORS.post : COLORS.pre;
  let vtAnn = {};
  let fvAnn = {};
  let note = '';

  if (live) {
    fvSets.push(line('Current Trial', live.pts.fv, live.color, { width: 2.8, order: 0 }));
    vtSets.push(line('Current Trial', live.pts.vt, live.color, { width: 2.8, order: 0 }));
  } else if (sel) {
    const p = curvePoints(sel.curve, sel.m, Infinity, { anchor });
    const lbl = `Trial ${sel.number}${sel.id === phase.eval.bestTrialId ? ' (best)' : ''}`;
    fvSets.push(line(lbl, p.fv, color, { width: 2.8, order: 0 }));
    vtSets.push(line(lbl, p.vt, color, { width: 2.8, order: 0 }));
    vtAnn = vtAnnotations(sel.m, color, { qc: sel.qc, events: sel.curve.events });
    fvAnn = fvAnnotations(sel.m, sel.qc, sel.curve.artefacts, sel.curve.events, {
      color,
      anchor,
      tlc: sel.curve.tlc ?? phase.mech.tlc,
      curve: sel.curve,
    });
    note = `Showing ${lbl} (${s.phase === 'post' ? 'Post-BD' : 'Pre-BD'}). Click any Trial row below to inspect it.${
      useTlc ? ' X-axis reversed from TLC → RV (showing hyperinflation shift).' : ''}`;
  } else {
    const prev = previewTrial();
    const p = curvePoints(prev.curve, prev.m, Infinity, { anchor });
    fvSets.push(line('Preview (ideal)', p.fv, color, { width: 2.2, dash: [3, 2], order: 0 }));
    vtSets.push(line('Preview (ideal)', p.vt, color, { width: 2.2, dash: [3, 2], order: 0 }));
    vtAnn = vtAnnotations(prev.m, color);
    fvAnn = fvAnnotations(prev.m, null, [], null, {
      color,
      anchor,
      tlc: prev.curve.tlc ?? phase.mech.tlc,
      curve: prev.curve,
    });
    note = 'Live preview of an ideal manoeuvre for the current physiology. Press “Run Trial” (coached, animated) or “Auto Session”.';
  }

  const fixedFv = live && !useTlc ? live.bounds.fv : {};
  const fixedVt = live ? live.bounds.vt : {};
  setData(fvChart, fvSets, { kind: 'fv', annotations: fvAnn, fixed: fixedFv, anchor });
  setData(vtChart, vtSets, { kind: 'vt', annotations: vtAnn, fixed: fixedVt });
  if (!live) $('#sim-chart-note', root).textContent = note;
}

/** Keep both FVL and V–T axes completely stable during animation (including Pre/Post & long COPD FET). */
function fixedBounds(pred, incomingTrial) {
  const s = store.state;
  const phase = currentPhase();
  const other = s.phase === 'post' ? s.session.pre : s.session.post;
  const otherBest = other?.trials.find((t) => t.id === other.eval.bestTrialId);
  const pool = [...phase.trials, ...(otherBest ? [otherBest] : []), ...(incomingTrial ? [incomingTrial] : [])];

  let maxF = pred.m.PEF;
  let maxV = pred.m.FVC;
  let minF = -pred.m.PIF;
  let maxFet = pred.m.FET;
  for (const t of pool) {
    maxF = Math.max(maxF, t.m.PEF);
    maxV = Math.max(maxV, t.m.FVC);
    minF = Math.min(minF, -t.m.PIF);
    maxFet = Math.max(maxFet, t.m.FET);
  }
  return {
    fv: {
      xMax: Math.ceil(maxV + 0.6),
      yMax: 2 * Math.ceil((maxF + 0.8) / 2),
      yMin: -2 * Math.ceil((-minF + 0.5) / 2),
    },
    vt: {
      xMax: Math.max(10, Math.ceil(maxFet + 1)),
      yMax: Math.ceil(maxV + 0.6),
    },
  };
}

function renderSession() {
  if (!root) return;
  const s = store.state;
  const phase = currentPhase();
  $$('#sim-phase button', root).forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.phase === s.phase));
    b.disabled = b.dataset.phase === 'post' && !s.session.post;
  });
  $('#btn-run', root).disabled = phase.trials.length >= MAX_TRIALS;
  $('#btn-auto', root).disabled = phase.trials.length >= MAX_TRIALS || phase.eval.sessionComplete;
  $('#btn-bd', root).disabled = !!s.session.post || s.session.pre.trials.length === 0;
  $('#btn-bd', root).title = s.session.pre.trials.length === 0 ? 'Run the Pre phase first' : 'Salbutamol 400 µg via spacer, wait 15 minutes';
  $('#sim-ref-label', root).textContent = REFERENCE_SETS[s.refSet].label;
  drawCharts();
  renderTrials(phase);
  renderResults();
  renderVolumes();
}

function renderTrials(phase) {
  const s = store.state;
  const sel = selectedTrial();
  $('#sim-trial-count', root).textContent = `· ${s.phase === 'post' ? 'Post-BD' : 'Pre'} · ${phase.trials.length}/${MAX_TRIALS}`;
  const e = phase.eval;
  $('#sim-grades', root).innerHTML = phase.trials.length
    ? `<span>FEV₁ grade ${gradeTag(e.fev1Grade)}</span><span>FVC grade ${gradeTag(e.fvcGrade)}</span>
       <span class="text-slate-500">ΔFEV₁ ${e.fev1Diff == null ? '—' : (e.fev1Diff * 1000).toFixed(0) + ' mL'} · ΔFVC ${e.fvcDiff == null ? '—' : (e.fvcDiff * 1000).toFixed(0) + ' mL'}</span>
       ${e.sessionComplete ? '<span class="tag-ok">Session complete (≥3 acceptable, repeatable)</span>' : ''}`
    : '';
  if (!phase.trials.length) {
    $('#sim-trials', root).innerHTML = `<tbody><tr><td class="py-6 text-center text-sm text-slate-500">No Trials yet in this phase. Press <b>Run Trial</b> (coached, animated) or <b>Auto Session</b>.</td></tr></tbody>`;
    $('#sim-trial-detail', root).innerHTML = '';
    return;
  }
  const rows = phase.trials.map((t) => {
    const best = t.id === e.bestTrialId;
    const issues = t.qc.reasons.length ? t.qc.reasons.join('; ') : '—';
    return `<tr data-trial="${t.id}" class="cursor-pointer ${t === sel ? 'bg-indigo-50' : 'hover:bg-slate-50'} ${t.included ? '' : 'opacity-50'}">
      <td class="font-semibold">${t.number}${best ? ' <span class="tag-std">best</span>' : ''}</td>
      <td class="num">${fmt(t.m.FEV1)}</td><td class="num">${fmt(t.m.FVC)}</td>
      <td class="num">${fmt(t.m.FEV1FVC * 100, 1)}</td><td class="num">${fmt(t.m.PEF, 1)}</td>
      <td class="num">${fmt(t.m.FET, 1)}</td><td class="num">${fmt(t.m.BEV * 1000, 0)}</td>
      <td>${statusTag(t.qc.fev1)}</td><td>${statusTag(t.qc.fvc)}</td>
      <td class="max-w-56 text-xs text-slate-600">${escapeHtml(issues)}</td>
      <td class="text-center"><input type="checkbox" data-include="${t.id}" ${t.included ? 'checked' : ''} aria-label="Include Trial ${t.number}" /></td>
    </tr>`;
  });
  $('#sim-trials', root).innerHTML = `<thead><tr>
      <th>#</th><th class="num">FEV₁ L</th><th class="num">FVC L</th><th class="num">FEV₁/FVC %</th><th class="num">PEF L/s</th>
      <th class="num">FET s</th><th class="num">BEV mL</th><th>FEV₁</th><th>FVC</th><th>Issues</th><th class="text-center">Use</th>
    </tr></thead><tbody>${rows.join('')}</tbody>`;

  if (sel) {
    const art = sel.curve.artefacts.map((a) => artefactLabel(a)).join(', ');
    $('#sim-trial-detail', root).innerHTML = `
      <div class="rounded-lg border border-slate-200 p-3">
        <p class="mb-2 text-xs font-semibold text-slate-700">Trial ${sel.number} — ATS/ERS 2019 checks ${art ? `<span class="ml-2 font-normal text-rose-600">Observed: ${escapeHtml(art)}</span>` : ''}</p>
        <ul class="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
          ${sel.qc.checks.map((c) => `<li class="flex gap-2"><span class="${c.ok ? 'text-emerald-600' : 'text-rose-600'} font-bold">${c.ok ? '✓' : '✗'}</span>
            <span><b>${c.label}</b> <span class="text-slate-400">(${c.affects})</span><br/><span class="text-slate-600">${c.detail}</span></span></li>`).join('')}
        </ul>
      </div>`;
  }
}

function isCompositeBest(phase) {
  if (!phase?.eval.best || !phase.eval.bestTrialId) return false;
  const bt = phase.trials.find((t) => t.id === phase.eval.bestTrialId);
  if (!bt) return false;
  return Math.abs(bt.m.FEV1 - phase.eval.best.FEV1) > 1e-4 || Math.abs(bt.m.FVC - phase.eval.best.FVC) > 1e-4;
}

function renderResults() {
  const s = store.state;
  const pre = s.session.pre.eval.best;
  const post = s.session.post?.eval.best;
  const legacy = s.standard === 'legacy';
  let values = pre;
  let src = 'Pre-bronchodilator best values';
  if (!pre) {
    values = previewTrial().m;
    src = 'Preview — ideal manoeuvre (no Trials yet)';
  }
  $('#sim-results-src', root).textContent = src;

  const c = compareAll(values, s.subject, s.refSet);
  const cp = post ? compareAll(post, s.subject, s.refSet) : null;
  const bdr = pre && post ? assessBdr(pre, post, s.subject, s.refSet, s.standard) : null;

  $('#sim-bdr-badge', root).innerHTML = bdr?.tested
    ? `<span class="${bdr.positive ? 'tag-ok' : 'tag-std'}">BDR: ${bdr.positive ? `Positive (${bdr.which.join(' & ')})` : 'Not significant'}</span>`
    : '';

  const chgHeader = legacy ? 'Δ %Base' : 'Δ %Pred';
  const head = `<thead><tr><th>Parameter</th><th>Unit</th><th class="num">Pred</th><th class="num">LLN</th>
    <th class="num">${pre ? 'Pre' : 'Preview'}</th><th class="num">%Pred</th><th class="num">z-score</th>
    ${cp ? `<th class="num">Post</th><th class="num">%Pred</th><th class="num">z-score</th><th class="num">Δ</th><th class="num">${chgHeader}</th>` : ''}</tr></thead>`;

  const rows = REPORT_PARAMS.map((p) => {
    const r = c[p.key];
    const cells = `<td class="num">${fmtParam(p, r?.pred)}</td><td class="num">${fmtParam(p, r?.lln)}</td>
      <td class="num font-semibold ${zClass(r?.z)}">${fmtParam(p, r?.measured)}</td>
      <td class="num">${fmt(r?.pctPred, 0)}</td><td class="num ${zClass(r?.z)}">${fmt(r?.z, 2)}</td>`;
    let postCells = '';
    if (cp) {
      const q = cp[p.key];
      const hasBoth = r?.measured != null && q?.measured != null;
      const skipDelta = ['FET', 'BEV', 'FEF50FIF50'].includes(p.key);
      let deltaTxt = '—';
      let pctTxt = '—';
      let pctCls = '';

      if (hasBoth && !skipDelta) {
        const diff = q.measured - r.measured;
        if (p.pct) {
          deltaTxt = `${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)} pp`;
        } else if (p.unit === 'L') {
          deltaTxt = `${diff >= 0 ? '+' : ''}${(diff * 1000).toFixed(0)} mL`;
        } else {
          deltaTxt = `${diff >= 0 ? '+' : ''}${diff.toFixed(p.digits ?? 2)}`;
        }

        if (!p.pct) {
          if (!legacy) {
            if (r.pred) {
              const pctPredChg = (diff / r.pred) * 100;
              pctTxt = `${pctPredChg >= 0 ? '+' : ''}${pctPredChg.toFixed(1)}%`;
              if ((p.key === 'FEV1' || p.key === 'FVC') && pctPredChg > 10) pctCls = 'font-bold text-emerald-700';
            }
          } else if (r.measured > 0) {
            const pctBaseChg = (diff / r.measured) * 100;
            pctTxt = `${pctBaseChg >= 0 ? '+' : ''}${pctBaseChg.toFixed(1)}%`;
            if ((p.key === 'FEV1' || p.key === 'FVC') && pctBaseChg >= 12 && diff >= 0.2) pctCls = 'font-bold text-emerald-700';
          }
        }
      }

      postCells = `<td class="num font-semibold ${zClass(q?.z)}">${fmtParam(p, q?.measured)}</td>
        <td class="num">${fmt(q?.pctPred, 0)}</td><td class="num ${zClass(q?.z)}">${fmt(q?.z, 2)}</td>
        <td class="num text-xs">${deltaTxt}</td><td class="num ${pctCls}">${pctTxt}</td>`;
    }
    return `<tr><td class="font-medium">${p.label}</td><td class="text-xs text-slate-500">${p.unit}</td>${cells}${postCells}</tr>`;
  });
  $('#sim-results', root).innerHTML = head + `<tbody>${rows.join('')}</tbody>`;

  const composite = isCompositeBest(s.session.pre) || isCompositeBest(s.session.post);
  $('#sim-results-foot', root).textContent =
    `LLN = 5th percentile (z = −1.645). ${
      legacy ? 'Legacy BDR: ΔFEV₁ or ΔFVC ≥ 12% of baseline AND ≥ 200 mL.' : 'ERS/ATS 2022 BDR: ΔFEV₁ or ΔFVC > 10% of predicted.'
    }${composite ? ' Note: Best FEV₁ and Best FVC come from different acceptable Trials (ATS/ERS 2019 composite rule), while plotted curves show the best manoeuvre (largest FEV₁ + FVC).' : ''}`;

  const quick = $('#sim-quick', root);
  if (pre) {
    const r = interpretSession(s.session, { refSet: s.refSet, standard: s.standard, ratioMethod: s.ratioMethod });
    quick.innerHTML = `<div class="callout-std flex flex-wrap items-center gap-2">
      <span><b>Quick interpretation</b> (${legacy ? 'Legacy' : 'ERS/ATS 2022'}): ${escapeHtml(r.summary)}</span>
      <button class="btn-ghost ml-auto px-2 py-1 text-xs" data-goto="trainer">Step-by-step →</button>
      <button class="btn-ghost px-2 py-1 text-xs" data-goto="report">View report →</button></div>`;
    $$('[data-goto]', quick).forEach((b) =>
      b.addEventListener('click', () => document.dispatchEvent(new CustomEvent('pft:navigate', { detail: b.dataset.goto }))));
  } else {
    quick.innerHTML = '';
  }
}

function extractVols(mech) {
  if (mech.volumes) return mech.volumes;
  const tv = 0.5;
  const erv = Math.max(0.2, mech.vc * 0.25);
  const irv = Math.max(0.2, mech.vc - tv - erv);
  const frc = mech.rv + erv;
  const ic = tv + irv;
  return { tlc: mech.tlc, vc: mech.vc, rv: mech.rv, frc, ic, erv, tv, irv, rvTlc: mech.rv / mech.tlc, icTlc: ic / mech.tlc };
}

function renderVolumes() {
  const s = store.state;
  const preMech = s.session.pre.mech;
  const postMech = s.session.post?.mech;
  const b = preMech.basis;
  const bVols = b.volumes ?? {
    tlc: b.tlc, vc: b.fvc, rv: b.rv, frc: b.frc,
    erv: Math.max(0.2, b.frc - b.rv), tv: 0.5, irv: Math.max(0.2, b.tlc - b.frc - 0.5),
    ic: b.tlc - b.frc, rvTlc: b.rv / b.tlc, icTlc: (b.tlc - b.frc) / b.tlc,
  };
  const preV = extractVols(preMech);
  const postV = postMech ? extractVols(postMech) : null;

  const rows = [
    ['TLC (L)', bVols.tlc, preV.tlc, postV?.tlc, 2],
    ['VC (L)', bVols.vc, preV.vc, postV?.vc, 2],
    ['IC (L)', bVols.ic, preV.ic, postV?.ic, 2],
    ['FRC (L)', bVols.frc, preV.frc, postV?.frc, 2],
    ['ERV (L)', bVols.erv, preV.erv, postV?.erv, 2],
    ['RV (L)', bVols.rv, preV.rv, postV?.rv, 2],
    ['RV/TLC (%)', bVols.rvTlc * 100, preV.rvTlc * 100, postV ? postV.rvTlc * 100 : null, 0],
    ['IC/TLC (%)', bVols.icTlc * 100, preV.icTlc * 100, postV ? postV.icTlc * 100 : null, 0],
  ];

  const maxTlc = Math.max(bVols.tlc, preV.tlc, postV?.tlc ?? 0);
  const bar = (v) => {
    const w = (v.tlc / maxTlc) * 100;
    const pct = (x) => ((x / v.tlc) * 100).toFixed(2);
    const frcPct = ((v.frc / v.tlc) * 100).toFixed(2);
    return `<div class="relative h-5 rounded bg-slate-100" style="width:${w.toFixed(1)}%">
      <div class="flex h-full overflow-hidden rounded">
        <div class="h-full bg-slate-400" style="width:${pct(v.rv)}%" title="RV ${fmt(v.rv)} L"></div>
        <div class="h-full bg-emerald-500" style="width:${pct(v.erv)}%" title="ERV ${fmt(v.erv)} L"></div>
        <div class="h-full bg-sky-400" style="width:${pct(v.tv)}%" title="TV ${fmt(v.tv)} L"></div>
        <div class="h-full bg-indigo-500" style="width:${pct(v.irv)}%" title="IRV ${fmt(v.irv)} L"></div>
      </div>
      <div class="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-slate-900" style="left:${frcPct}%" title="FRC ${fmt(v.frc)} L"></div>
    </div>`;
  };

  $('#sim-volumes', root).innerHTML = `
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <table class="tbl text-xs">
        <thead><tr><th>Volume</th><th class="num">Pred</th><th class="num">Pre</th>${postV ? '<th class="num">Post-BD</th>' : ''}</tr></thead>
        <tbody>${rows.map(([k, pr, m, po, d]) => `<tr><td class="font-medium">${k}</td>
          <td class="num">${fmt(pr, d)}</td><td class="num font-semibold">${fmt(m, d)}</td>
          ${postV ? `<td class="num font-semibold text-emerald-700">${fmt(po, d)}</td>` : ''}</tr>`).join('')}</tbody>
      </table>
      <div class="space-y-2.5 text-xs">
        <div><p class="mb-1 text-slate-500">Predicted (TLC ${fmt(bVols.tlc, 2)} L)</p>${bar(bVols)}</div>
        <div><p class="mb-1 text-slate-500">Pre-BD (TLC ${fmt(preV.tlc, 2)} L · RV/TLC ${(preV.rvTlc * 100).toFixed(0)}%)</p>${bar(preV)}</div>
        ${postV ? `<div><p class="mb-1 text-emerald-700">Post-BD (TLC ${fmt(postV.tlc, 2)} L · RV/TLC ${(postV.rvTlc * 100).toFixed(0)}%)</p>${bar(postV)}</div>` : ''}
        <p class="text-[11px] text-slate-500">
          <span class="inline-block h-2 w-2.5 rounded-sm bg-slate-400"></span> RV
          <span class="ml-1.5 inline-block h-2 w-2.5 rounded-sm bg-emerald-500"></span> ERV
          <span class="ml-1.5 inline-block h-2 w-2.5 rounded-sm bg-sky-400"></span> TV
          <span class="ml-1.5 inline-block h-2 w-2.5 rounded-sm bg-indigo-500"></span> IRV
          <span class="ml-1.5 inline-block h-2.5 w-0.5 bg-slate-900 align-middle"></span> FRC
        </p>
      </div>
    </div>
    <p class="callout-warn mt-3 text-xs">TLC, RV and FRC cannot be measured by spirometry. These illustrative body-box values demonstrate gas trapping (↑ RV/TLC, ↓ IC/TLC in COPD), proportional shrinkage in IPF, low ERV/FRC in obesity, and post-BD volume recruitment.</p>`;
}
