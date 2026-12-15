/**
 * Tab 3 — Execution method & quality control (ATS/ERS 2019).
 * Three-phase technique, back-extrapolation, acceptability/usability table, grading,
 * and an interactive dual-chart (FVL + V–T) error gallery covering all ATS/ERS 2019 artefacts
 * with QC badges and technician remediation tips.
 */
import { store } from '../state.js';
import { buildMechanics, simulateManoeuvre } from '../core/model.js';
import { measure } from '../core/measure.js';
import { judgeTrial, GRADE_TEXT } from '../core/qc.js';
import { settingsFromPreset } from '../core/presets.js';
import { createFvChart, createVtChart, setData, line, curvePoints, fvAnnotations, vtAnnotations, COLORS } from '../ui/charts.js';
import { $, $$, fmt, statusTag } from '../ui/dom.js';

let root;
let bevChart;
let phasesChart;
let inspectFv;
let inspectVt;
const thumbCharts = new Map();
let activeErrorId = 'slow';

const GALLERY = [
  {
    id: 'good',
    title: 'Good manoeuvre',
    short: 'Good',
    opt: {},
    lookFor: 'FVL: sharp early PEF (< 120 ms), smooth uninterrupted descent, closed inspiratory loop. V–T: rapid vertical start (tiny BEV), clear volume plateau (< 25 mL in final 1 s).',
    remediation: 'Reinforce positive feedback ("Great effort — let\'s do two more just like that!") to achieve ≥ 3 acceptable, repeatable trials within 150 mL.',
  },
  {
    id: 'slow',
    title: 'Slow start / hesitation',
    short: 'Hesitation (BEV)',
    opt: { slowStart: true },
    lookFor: 'FVL: delayed, rounded peak flow shifted right. V–T: sluggish concave start before steep slope → large BEV (> max(100 mL, 5 % FVC)), rendering both FEV₁ and FVC unusable.',
    remediation: 'Coach an explosive start immediately from TLC ("Blast it out like blowing out birthday candles!"). Ensure TLC pause is < 2 s so elastic recoil is not lost.',
  },
  {
    id: 'cough',
    title: 'Cough in first second',
    short: 'Cough (< 1 s)',
    opt: { cough: true },
    lookFor: 'FVL: abrupt downward notch and transient spike during early expiration. V–T: step/ripple before 1 s → invalidates FEV₁ (unusable), while FVC may remain acceptable if EOFE is met.',
    remediation: 'Pause 1–2 minutes, offer a sip of water to clear secretions, and coach a smooth continuous blast rather than throat-clearing.',
  },
  {
    id: 'early',
    title: 'Early termination',
    short: 'Early stop',
    opt: { earlyTermination: true },
    lookFor: 'FVL: premature flow drop-off back to zero before reaching full FVC. V–T: curve terminates abruptly while still rising steeply (no plateau < 25 mL/s, FET < 15 s) → FVC not acceptable (usable only); FEV₁ may remain acceptable.',
    remediation: 'Coach vigorously throughout expiration ("Keep blowing… keep pushing… empty all the way out!") until a 1 s volume plateau appears or FET reaches 15 s.',
  },
  {
    id: 'submaxEffort',
    title: 'Submaximal effort',
    short: 'Submax effort',
    opt: { submaxEffort: true },
    lookFor: 'FVL: markedly blunted, rounded PEF with slow initial rise and flattened top (can falsely mimic upper-airway obstruction or reduce both PEF and FEV₁). V–T: reduced early slope.',
    remediation: 'Demonstrate the manoeuvre yourself, stand up to coach enthusiastically ("Harder! Blast!"), check for chest/abdominal pain, fatigue, or poor comprehension.',
  },
  {
    id: 'submax',
    title: 'Submaximal inspiration',
    short: 'Submax insp',
    opt: { submaxInspiration: true },
    lookFor: 'FVL: inspiratory limb overshoots volume zero to the left (FIVC > FVC by > max(100 mL, 5 % FVC)), leaving an open gap at the start because expiration did not begin at true TLC.',
    remediation: 'Coach a rapid, maximal breath IN until lungs feel completely full ("Big deep breath in… more, more… NOW blast!").',
  },
  {
    id: 'glottic',
    title: 'Glottic closure (Valsalva)',
    short: 'Glottic closure',
    opt: { glotticClosure: 'early' },
    lookFor: 'FVL: abrupt vertical cliff where flow plunges straight to 0 L/s. V–T: sudden flat horizontal shelf (zero flow before emptying) — if within 1 s, both FEV₁ and FVC are unusable; after 1 s, FVC fails.',
    remediation: 'Instruct the patient to keep their throat open ("Blow out smoothly like fogging a mirror, do not hold your breath or bear down").',
  },
  {
    id: 'leak',
    title: 'Mouthpiece / lip leak',
    short: 'Leak',
    opt: { leak: true },
    lookFor: 'FVL: underestimated FVC/flows and failure of the inspiratory loop to close cleanly back to volume zero. V–T: blunted peak volume and slow drift/failure to sustain plateau.',
    remediation: 'Check lip seal around the mouthpiece, verify noseclip placement, inspect filter/circuit seals, and leave well-fitting dentures in place (remove loose ones).',
  },
  {
    id: 'extra',
    title: 'Extra breath during expiration',
    short: 'Extra breath',
    opt: { extraBreath: true },
    lookFor: 'FVL: mid-expiratory dip toward/below zero followed by a second expiratory hump. V–T: distinct upward step/second rise artificially inflating FVC.',
    remediation: 'Remind the patient not to take a breath in through their nose or around the mouthpiece during exhalation; confirm the noseclip is snug.',
  },
  {
    id: 'obstructed',
    title: 'Obstructed mouthpiece',
    short: 'Mouthpiece block',
    opt: { obstructedMouthpiece: true },
    lookFor: 'FVL: truncated flat or jagged expiratory flow ceiling (mimicking fixed/intrathoracic UAO) with prolonged emptying. V–T: slowed early rise with reduced FEV₁ and PEF.',
    remediation: 'Check that teeth are resting gently around (not biting) the mouthpiece and the tongue stays flat underneath the mouthpiece opening.',
  },
];

export function mount(el) {
  root = el;
  el.innerHTML = `
  <div class="mb-5">
    <h2 class="h2">Execution Method &amp; Quality Control</h2>
    <p class="lead">A spirogram is only as good as the manoeuvre. ATS/ERS 2019 defines how to perform it, when FEV₁ and FVC are acceptable or usable, and how to grade the session.</p>
  </div>

  <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
    ${phaseCard(1, 'Maximal inspiration', 'bg-indigo-600', [
      'Inspire rapidly and completely to TLC',
      'Pause at TLC for < 2 s (longer pauses lower PEF and FEV₁)',
      'Lips sealed around the mouthpiece; noseclip on',
    ])}
    ${phaseCard(2, 'Blast out', 'bg-rose-600', [
      'Exhale with maximal effort, zero hesitation',
      'BEV ≤ 5 % of FVC or 0.100 L, whichever is greater',
      'Sharp PEF reached early (normally < 120 ms)',
    ])}
    ${phaseCard(3, 'Sustain → complete', 'bg-amber-600', [
      'Keep blowing until EOFE: plateau < 0.025 L over ≥ 1 s, or FET ≥ 15 s',
      'Immediately take a maximal inspiration back to TLC (FIVC)',
      'FIVC − FVC must be ≤ 0.100 L or 5 % of FVC (whichever is greater)',
    ])}
  </div>

  <div class="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
    <div class="card card-pad">
      <h3 class="h3">Back-extrapolation &amp; time zero (t₀)</h3>
      <p class="lead mb-2">Time zero is where the tangent through the steepest point of the volume–time curve (PEF) crosses zero volume. Volume already exhaled at t₀ is the <b>BEV</b>; FEV₁ is read at t₀ + 1.0 s.</p>
      <div class="chart-vt relative h-64"><canvas id="tq-bev"></canvas></div>
      <p id="tq-bev-note" class="mt-2 text-xs text-slate-600"></p>
    </div>
    <div class="card card-pad">
      <h3 class="h3">The three phases on a good manoeuvre</h3>
      <p class="lead mb-2">Volume–time curve of a clean manoeuvre with the ATS/ERS 2019 phases and key timepoints.</p>
      <div class="chart-vt relative h-64"><canvas id="tq-phases"></canvas></div>
    </div>
  </div>

  <div class="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-5">
    <div class="card card-pad lg:col-span-3">
      <div class="mb-3 flex items-center justify-between"><h3 class="h3">Acceptability &amp; usability</h3><span class="tag-std">ATS/ERS 2019 Table 7</span></div>
      <div class="overflow-x-auto">
      <table class="tbl text-xs">
        <thead><tr><th>Criterion</th><th class="text-center">Acceptable FEV₁</th><th class="text-center">Acceptable FVC</th><th class="text-center">Usable FEV₁</th><th class="text-center">Usable FVC</th></tr></thead>
        <tbody>
          ${row('BEV ≤ 5 % of FVC or 0.100 L (whichever is greater)', 1, 1, 1, 1)}
          ${row('No faulty zero-flow setting', 1, 1, 1, 1)}
          ${row('No cough in the first second', 1, 0, 1, 0)}
          ${row('No glottic closure in the first second', 1, 1, 1, 1)}
          ${row('No glottic closure after 1 s', 0, 1, 0, 0)}
          ${row('EOFE: plateau < 0.025 L in ≥ 1 s, OR FET ≥ 15 s, OR repeatable maximal FVC', 0, 1, 0, 0)}
          ${row('No obstructed mouthpiece; no leak', 1, 1, 0, 0)}
          ${row('No extra breath during expiration (inflates FVC)', 0, 1, 0, 1)}
          ${row('FIVC − FVC ≤ 0.100 L or 5 % of FVC (maximal inspiration)', 1, 1, 0, 0)}
        </tbody>
      </table></div>
      <p class="mt-2 text-xs text-slate-500">A <b>usable</b> value is not fully acceptable but may still be reported; the session grade warns the interpreter.</p>
    </div>
    <div class="card card-pad lg:col-span-2">
      <div class="mb-3 flex items-center justify-between"><h3 class="h3">Repeatability &amp; grading</h3><span class="tag-std">Table 10</span></div>
      <p class="mb-2 text-sm text-slate-700">Repeatability (age &gt; 6 y): the two largest <b>acceptable</b> FVC values differ by ≤ <b>0.150 L</b>, and likewise for FEV₁. Obtain at least 3 acceptable Trials, up to 8.</p>
      <table class="tbl text-xs">
        <thead><tr><th>Grade</th><th>Criterion (FEV₁ and FVC graded separately)</th></tr></thead>
        <tbody>${Object.entries(GRADE_TEXT).map(([g, t]) => `<tr><td class="text-center font-bold">${g}</td><td>${t}</td></tr>`).join('')}</tbody>
      </table>
      <p class="mt-2 text-xs text-slate-500">Best values: largest acceptable FEV₁ and largest acceptable FVC, even from different Trials. Flows (PEF, FEF₂₅₋₇₅) come from the Trial with the largest FEV₁ + FVC.</p>
    </div>
  </div>

  <div class="mt-6">
    <div class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <h3 class="h3">ATS/ERS 2019 Error Gallery (FVL + V–T Inspector)</h3>
      <p class="text-xs text-slate-500">Generated live for the current Subject and judged by the ATS/ERS 2019 QC engine · click any scenario below</p>
    </div>

    <div class="card card-pad mb-4">
      <div class="mb-3 flex flex-wrap items-center gap-1.5" id="tq-error-chips">
        ${GALLERY.map((g) => `<button type="button" class="chip" data-err="${g.id}" aria-pressed="${g.id === activeErrorId}">${g.short}</button>`).join('')}
      </div>
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div class="lg:col-span-8">
          <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 id="tq-ins-title" class="text-base font-semibold text-slate-900"></h4>
            <div id="tq-ins-badges" class="flex flex-wrap items-center gap-2 text-xs"></div>
          </div>
          <div class="grid grid-cols-1 gap-4 md:grid-cols-5">
            <div class="md:col-span-2">
              <p class="mb-1 text-xs font-semibold text-slate-600">Flow–Volume loop <span class="font-normal text-slate-400">(2:1)</span></p>
              <div class="chart-fv relative h-64"><canvas id="tq-ins-fv"></canvas></div>
            </div>
            <div class="md:col-span-3">
              <p class="mb-1 text-xs font-semibold text-slate-600">Volume–Time curve</p>
              <div class="chart-vt relative h-64"><canvas id="tq-ins-vt"></canvas></div>
            </div>
          </div>
          <div id="tq-ins-metrics" class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600"></div>
        </div>
        <div class="space-y-3 lg:col-span-4">
          <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <p class="font-semibold text-slate-800">What to look for</p>
            <p id="tq-ins-look" class="mt-1 leading-relaxed text-slate-600"></p>
          </div>
          <div class="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs">
            <p class="font-semibold text-emerald-900">Technician coaching &amp; remediation</p>
            <p id="tq-ins-fix" class="mt-1 leading-relaxed text-emerald-900/90"></p>
          </div>
          <div class="rounded-lg border border-slate-200 p-3 text-xs">
            <p class="mb-1.5 font-semibold text-slate-800">ATS/ERS 2019 QC checks</p>
            <ul id="tq-ins-checks" class="space-y-1"></ul>
          </div>
        </div>
      </div>
    </div>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5" id="tq-gallery"></div>
  </div>`;

  $('#tq-gallery', el).innerHTML = GALLERY.map((g) => `
    <button type="button" data-err="${g.id}" class="card p-3 text-left transition hover:border-indigo-300">
      <p class="text-xs font-semibold text-slate-800">${g.title}</p>
      <div class="relative mt-1 h-32"><canvas id="tq-g-${g.id}"></canvas></div>
      <div id="tq-g-${g.id}-qc" class="mt-2 flex flex-wrap gap-1 text-[11px]"></div>
    </button>`).join('');

  bevChart = createVtChart($('#tq-bev', el));
  phasesChart = createVtChart($('#tq-phases', el));
  inspectFv = createFvChart($('#tq-ins-fv', el));
  inspectVt = createVtChart($('#tq-ins-vt', el));
  for (const g of GALLERY) {
    thumbCharts.set(g.id, createFvChart($(`#tq-g-${g.id}`, el), { compact: true }));
  }

  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-err]');
    if (!b) return;
    activeErrorId = b.dataset.err;
    renderInspector();
  });

  store.on('subject', render);
  store.on('options', render);
  render();
}

export function onShow() {
  render();
}

function phaseCard(n, title, color, items) {
  return `<div class="card card-pad">
    <div class="flex items-center gap-3"><span class="flex h-8 w-8 items-center justify-center rounded-full ${color} text-sm font-bold text-white">${n}</span>
    <p class="h3">${title}</p></div>
    <ul class="mt-3 list-disc space-y-1 pl-5 text-sm text-slate-700">${items.map((i) => `<li>${i}</li>`).join('')}</ul></div>`;
}

function row(label, ...cells) {
  const mark = (c) => (c ? '<span class="font-bold text-emerald-600">Yes</span>' : '<span class="text-slate-400">No</span>');
  return `<tr><td>${label}</td>${cells.map((c) => `<td class="text-center">${mark(c)}</td>`).join('')}</tr>`;
}

function runScenario(mech, g) {
  const c = simulateManoeuvre(mech, g.opt);
  const m = measure(c);
  const qc = judgeTrial(m, c.artefacts, null, c.events);
  return { c, m, qc };
}

function render() {
  if (!root) return;
  const { subject, refSet } = store.state;
  const mech = buildMechanics(subject, settingsFromPreset('normal'), { refSet });

  // 1. Back-extrapolation on a hesitant start, zoomed to 0..1.6 s (no top clipping)
  const slow = simulateManoeuvre(mech, { slowStart: true });
  const ms = measure(slow);
  const raw = slow.t.map((t, i) => ({ x: t, y: slow.vol[i] })).filter((p) => p.x <= 1.6);
  let iPeak = 0;
  for (let i = 1; i < slow.flow.length; i++) if (slow.flow[i] > slow.flow[iPeak]) iPeak = i;
  const peakPt = { x: slow.t[iPeak], y: slow.vol[iPeak] };
  const yMaxBev = Math.max(1.5, Math.ceil((raw.at(-1)?.y ?? 2) * 2) / 2);
  const tanEndX = Math.min(1.55, ms.t0 + yMaxBev / Math.max(0.5, ms.PEF));
  const tangent = [
    { x: ms.t0, y: 0 },
    { x: tanEndX, y: (tanEndX - ms.t0) * ms.PEF },
  ];

  setData(bevChart, [
    line('Volume–time (hesitant start)', raw, COLORS.pre, { width: 2.5 }),
    line('Tangent at PEF', tangent, '#e11d48', { width: 1.6, dash: [5, 4] }),
  ], {
    kind: 'vt',
    fixed: { xMin: 0, xMax: 1.6, yMax: yMaxBev },
    annotations: {
      t0: { type: 'line', xMin: ms.t0, xMax: ms.t0, borderColor: '#e11d48', borderWidth: 1, borderDash: [3, 3] },
      bevSeg: { type: 'line', xMin: ms.t0, xMax: ms.t0, yMin: 0, yMax: ms.BEV, borderColor: '#e11d48', borderWidth: 4 },
      t0l: { type: 'label', xValue: ms.t0, yValue: 0, yAdjust: -12, xAdjust: 32, content: `t₀ = ${(ms.t0 * 1000).toFixed(0)} ms`, color: '#e11d48', font: { size: 10.5, weight: '600' } },
      bevPt: { type: 'point', xValue: ms.t0, yValue: ms.BEV, radius: 5, backgroundColor: '#e11d48', borderColor: '#fff', borderWidth: 1.5 },
      bevL: { type: 'label', xValue: ms.t0, yValue: ms.BEV, xAdjust: 48, yAdjust: -8, content: `BEV ${(ms.BEV * 1000).toFixed(0)} mL`, color: '#e11d48', font: { size: 11, weight: '700' }, backgroundColor: 'rgba(255,255,255,0.85)', padding: 2 },
      peakPt: { type: 'point', xValue: peakPt.x, yValue: peakPt.y, radius: 3.5, backgroundColor: COLORS.pre },
      fev1Mark: { type: 'line', xMin: ms.t0 + 1, xMax: ms.t0 + 1, borderColor: '#059669', borderWidth: 1, borderDash: [4, 3] },
      fev1Lbl: { type: 'label', xValue: ms.t0 + 1, yValue: Math.min(yMaxBev * 0.85, ms.FEV1), xAdjust: -28, yAdjust: 12, content: 't₀ + 1 s (FEV₁)', color: '#059669', font: { size: 10, weight: '600' } },
    },
  });
  const limitMl = Math.max(0.1, 0.05 * ms.FVC) * 1000;
  $('#tq-bev-note', root).innerHTML = `BEV <b>${(ms.BEV * 1000).toFixed(0)} mL</b> vs ATS/ERS 2019 limit <b>${limitMl.toFixed(0)} mL</b> (max of 100 mL or 5 % FVC) → ${
    ms.BEV * 1000 <= limitMl ? '<b class="text-emerald-700">acceptable start</b>' : '<b class="text-rose-700">unacceptable start (excessive hesitation before t₀)</b>'}.`;

  // 2. Phases on a good curve (with short TLC lead-in from -0.8 to 0 so Phase 1 is visible)
  const good = simulateManoeuvre(mech, {});
  const mg = measure(good);
  const pGood = curvePoints(good, mg);
  const vtWithLead = [{ x: -0.8, y: 0 }, { x: -0.02, y: 0 }, ...pGood.vt];
  setData(phasesChart, [line('Volume–time', vtWithLead, COLORS.pre, { width: 2.5 })], {
    kind: 'vt',
    fixed: { xMin: -0.9, xMax: Math.max(8, Math.ceil(mg.FET + 1)) },
    annotations: {
      a: { type: 'box', xMin: -0.9, xMax: 0, backgroundColor: 'rgba(79,70,229,0.08)', borderWidth: 0, label: { display: true, content: '① TLC', position: { x: 'center', y: 'start' }, font: { size: 10, weight: '600' }, color: '#4338ca' } },
      b: { type: 'box', xMin: 0, xMax: 1, backgroundColor: 'rgba(225,29,72,0.10)', borderWidth: 0, label: { display: true, content: '② Blast', position: { x: 'center', y: 'start' }, font: { size: 10, weight: '600' }, color: '#be123c' } },
      c: { type: 'box', xMin: 1, xMax: mg.FET, backgroundColor: 'rgba(217,119,6,0.08)', borderWidth: 0, label: { display: true, content: '③ Sustain → plateau', position: { x: 'center', y: 'start' }, font: { size: 10, weight: '600' }, color: '#b45309' } },
      f1: { type: 'point', xValue: 1, yValue: mg.FEV1, radius: 4.5, backgroundColor: COLORS.pre, borderColor: '#fff', borderWidth: 1.5 },
      f1l: { type: 'label', xValue: 1, yValue: mg.FEV1, xAdjust: 36, yAdjust: 12, content: `FEV₁ ${fmt(mg.FEV1)} L`, font: { size: 11, weight: '600' }, color: COLORS.pre },
      fvLine: { type: 'line', yMin: mg.FVC, yMax: mg.FVC, borderColor: 'rgba(100,116,139,0.4)', borderWidth: 1, borderDash: [3, 3] },
      fv: { type: 'label', xValue: Math.max(2.5, mg.FET * 0.65), yValue: mg.FVC, yAdjust: -11, content: `FVC ${fmt(mg.FVC)} L (plateau)`, font: { size: 10.5, weight: '600' }, color: COLORS.pre },
    },
  });

  // 3. Thumbnails for all 10 scenarios
  for (const g of GALLERY) {
    const { c, m, qc } = runScenario(mech, g);
    const pts = curvePoints(c, m);
    const col = qc.fev1 === 'acceptable' && qc.fvc === 'acceptable' ? COLORS.pre : '#e11d48';
    setData(thumbCharts.get(g.id), [
      line('ref', pGood.fv, COLORS.pred, { width: 1, dash: [4, 3] }),
      line(g.title, pts.fv, col, { width: 2 }),
    ], { kind: 'fv' });
    $(`#tq-g-${g.id}-qc`, root).innerHTML = `<span>FEV₁ ${statusTag(qc.fev1)}</span><span>FVC ${statusTag(qc.fvc)}</span>`;
  }

  renderInspector(mech, good, mg, pGood);
}

function renderInspector(mech, good, mg, pGood) {
  if (!root) return;
  const { subject, refSet } = store.state;
  mech ??= buildMechanics(subject, settingsFromPreset('normal'), { refSet });
  if (!good) {
    good = simulateManoeuvre(mech, {});
    mg = measure(good);
    pGood = curvePoints(good, mg);
  }

  const g = GALLERY.find((x) => x.id === activeErrorId) ?? GALLERY[0];
  const { c, m, qc } = runScenario(mech, g);
  const pts = curvePoints(c, m);
  const isOk = qc.fev1 === 'acceptable' && qc.fvc === 'acceptable';
  const curveColor = isOk ? COLORS.pre : '#e11d48';

  $$('#tq-error-chips .chip', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.err === g.id)));
  $$('#tq-gallery [data-err]', root).forEach((card) => {
    const on = card.dataset.err === g.id;
    card.classList.toggle('ring-2', on);
    card.classList.toggle('ring-indigo-500', on);
    card.classList.toggle('bg-indigo-50/40', on);
  });

  $('#tq-ins-title', root).textContent = g.title;
  $('#tq-ins-badges', root).innerHTML = `<span>FEV₁ ${statusTag(qc.fev1)}</span><span>FVC ${statusTag(qc.fvc)}</span>`;
  $('#tq-ins-look', root).textContent = g.lookFor;
  $('#tq-ins-fix', root).textContent = g.remediation;

  const fvSets = [
    line('Good reference', pGood.fv, COLORS.pred, { width: 1.4, dash: [5, 4], order: 10 }),
    line(g.title, pts.fv, curveColor, { width: 2.5, order: 1 }),
  ];
  const vtSets = [
    line('Good reference', pGood.vt, COLORS.pred, { width: 1.4, dash: [5, 4], order: 10 }),
    line(g.title, pts.vt, curveColor, { width: 2.5, order: 1 }),
  ];
  const fvAnn = fvAnnotations(m, qc, c.artefacts, c.events, { color: curveColor, curve: c });
  const vtAnn = vtAnnotations(m, curveColor, { qc, events: c.events });
  setData(inspectFv, fvSets, { kind: 'fv', annotations: fvAnn });
  setData(inspectVt, vtSets, { kind: 'vt', annotations: vtAnn });

  const fivcDiff = (m.FIVC - m.FVC) * 1000;
  $('#tq-ins-metrics', root).innerHTML = `
    <span><b>FEV₁</b> ${fmt(m.FEV1)} L</span>
    <span><b>FVC</b> ${fmt(m.FVC)} L</span>
    <span><b>PEF</b> ${fmt(m.PEF, 1)} L/s</span>
    <span><b>BEV</b> ${fmt(m.BEV * 1000, 0)} mL</span>
    <span><b>FET</b> ${fmt(m.FET, 1)} s</span>
    <span><b>Last 1 s</b> ${fmt(m.lastSecondVolume * 1000, 0)} mL</span>
    <span><b>FIVC−FVC</b> ${fivcDiff >= 0 ? '+' : ''}${fmt(fivcDiff, 0)} mL</span>`;

  $('#tq-ins-checks', root).innerHTML = qc.checks
    .map((chk) => `<li class="flex gap-1.5">
      <span class="${chk.ok ? 'text-emerald-600' : 'text-rose-600'} font-bold">${chk.ok ? '✓' : '✗'}</span>
      <span><b>${chk.label}</b> <span class="text-slate-400">(${chk.affects})</span><br/><span class="text-slate-600">${chk.detail}</span></span>
    </li>`)
    .join('');
}
