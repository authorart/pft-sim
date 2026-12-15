/**
 * Tab 6 — Vyntus SPIRO–style printable A4 clinical report of the Simulator's current Session.
 * Includes standard-aware BDR deltas (ERS/ATS 2022 Δ%Pred or Legacy Δ%Base), z-score bar plot
 * with LLN marker and overflow chevrons, 2:1 FVL + V–T graphs at 2× print DPI with optional
 * multi-trial repeatability overlays, ATS/ERS 2019 quality summary, and editable clinical fields.
 */
import { store } from '../state.js';
import { presetById } from '../core/presets.js';
import { ETHNIC_GROUPS, REFERENCE_SETS, Z_LLN } from '../core/reference.js';
import { autoRun, giveBronchodilator } from '../core/session.js';
import { interpretSession, assessBdr, compareAll, REPORT_PARAMS, STANDARDS } from '../core/interpret.js';
import { predictedLoop } from '../core/model.js';
import { measure } from '../core/measure.js';
import { createFvChart, createVtChart, setData, line, curvePoints, predictedDots, COLORS } from '../ui/charts.js';
import { $, $$, fmt, fmtParam, escapeHtml } from '../ui/dom.js';

let root;
let fv;
let vt;
let printedAt = new Date();

export function mount(el) {
  root = el;
  const refOpts = Object.values(REFERENCE_SETS).map((r) => `<option value="${r.id}">${r.label}</option>`).join('');
  el.innerHTML = `
  <div class="no-print mb-4 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h2 class="h2">Spirometry Report</h2>
      <p class="lead">Vyntus SPIRO–style summary of the Simulator's current Session. Fields with a dashed outline are editable. Use <b>Print / Save PDF</b> for an A4 copy.</p>
    </div>
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <div class="seg" id="rp-std"><button data-std="ers2022">ERS/ATS 2022</button><button data-std="legacy">Legacy</button></div>
      <select id="rp-ref" class="input w-auto py-1 text-xs" aria-label="Reference equations">${refOpts}</select>
      <label class="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700">
        <input id="rp-all-trials" type="checkbox" /> Acceptable trial overlays
      </label>
      <button id="rp-demo" class="btn-secondary">Run full Session</button>
      <button id="rp-print" class="btn-primary">Print / Save PDF</button>
    </div>
  </div>
  <div id="rp-empty" class="no-print"></div>
  <div class="overflow-x-auto pb-4">
    <article id="rp-page" class="report-page relative mx-auto w-[210mm] min-h-[287mm] overflow-hidden border border-slate-300 bg-white p-[9mm] text-[10px] leading-snug text-slate-900 shadow-lg"></article>
  </div>`;

  $('#rp-print', el).addEventListener('click', () => window.print());
  $('#rp-demo', el).addEventListener('click', () => {
    const s = store.state.session;
    autoRun(s, 'pre');
    giveBronchodilator(s);
    autoRun(s, 'post');
    store.touchSession();
  });
  $('#rp-std', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-std]');
    if (b) store.setOption('standard', b.dataset.std);
  });
  $('#rp-ref', el).addEventListener('change', (e) => store.setOption('refSet', e.target.value));
  $('#rp-all-trials', el).addEventListener('change', (e) => store.setOption('reportShowAllTrials', e.target.checked));

  store.on('session', () => !root.closest('[hidden]') && render());
  store.on('options', () => !root.closest('[hidden]') && render());
  render();
}

export function onShow() {
  render();
}

const editable = (key, value, cls = '') =>
  `<input data-field="${key}" value="${escapeHtml(value)}" class="w-full rounded border border-dashed border-slate-300 bg-transparent px-1 py-0.5 ${cls} focus:border-indigo-500 focus:outline-none" />`;

function isCompositeBest(phase) {
  if (!phase?.eval.best || !phase.eval.bestTrialId) return false;
  const bt = phase.trials.find((t) => t.id === phase.eval.bestTrialId);
  if (!bt) return false;
  return Math.abs(bt.m.FEV1 - phase.eval.best.FEV1) > 1e-4 || Math.abs(bt.m.FVC - phase.eval.best.FVC) > 1e-4;
}

function render() {
  if (!root) return;
  const s = store.state;
  const sess = s.session;
  const rep = s.report;
  const legacy = s.standard === 'legacy';
  printedAt = new Date();

  $$('#rp-std button', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.std === s.standard)));
  $('#rp-ref', root).value = s.refSet;
  $('#rp-all-trials', root).checked = s.reportShowAllTrials;

  const hasPre = !!sess.pre.eval.best;
  $('#rp-demo', root).hidden = hasPre && !!sess.post?.eval.best;
  $('#rp-empty', root).innerHTML = hasPre
    ? ''
    : `<div class="callout-warn mb-4">The current Session has no acceptable/usable Trials yet. Run Trials in the Simulator, or press <b>Run full Session</b> to generate Pre and Post sets for the selected Preset.</div>`;

  const subj = s.subject;
  const ref = REFERENCE_SETS[s.refSet];
  const bmi = subj.weightKg / (subj.heightCm / 100) ** 2;
  const dob = new Date(printedAt);
  dob.setFullYear(dob.getFullYear() - subj.age);
  const pre = sess.pre.eval;
  const post = sess.post?.eval;
  const c = hasPre ? compareAll(pre.best, subj, s.refSet) : null;
  const cp = post?.best ? compareAll(post.best, subj, s.refSet) : null;
  const bdr = hasPre && post?.best ? assessBdr(pre.best, post.best, subj, s.refSet, s.standard) : null;
  const interp = hasPre ? interpretSession(sess, { refSet: s.refSet, standard: s.standard, ratioMethod: s.ratioMethod }) : null;
  if (!rep.interpretationEdited) rep.interpretation = interp ? interp.summary : '';

  const date = printedAt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const time = printedAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  // Append FIF50 row if not already in REPORT_PARAMS
  const hasFif50Param = REPORT_PARAMS.some((p) => p.key === 'FIF50');
  const tableParams = hasFif50Param
    ? REPORT_PARAMS
    : [...REPORT_PARAMS, { key: 'FIF50', label: 'FIF₅₀', unit: 'L/s', gli: false, digits: 2 }];

  const getCellObj = (map, bestObj, key) => {
    if (map?.[key]) return map[key];
    if (bestObj && bestObj[key] != null) return { measured: bestObj[key], pred: null, lln: null, z: null, pctPred: null };
    return null;
  };

  const composite = isCompositeBest(sess.pre) || isCompositeBest(sess.post);

  const bdrBanner = bdr?.tested
    ? `<div class="mt-1 flex flex-wrap items-center justify-between gap-2 rounded border ${bdr.positive ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-slate-200 bg-slate-50 text-slate-700'} px-2 py-1 text-[9.5px]">
        <span><b>Bronchodilator response (${legacy ? 'Legacy ATS/ERS 2005' : 'ERS/ATS 2022'}):</b>
          ΔFEV₁ ${bdr.dFev1 >= 0 ? '+' : ''}${(bdr.dFev1 * 1000).toFixed(0)} mL (${legacy ? `${bdr.fev1PctBase >= 0 ? '+' : ''}${bdr.fev1PctBase.toFixed(1)}% base` : `${bdr.fev1PctPred >= 0 ? '+' : ''}${bdr.fev1PctPred.toFixed(1)}% pred`}) ·
          ΔFVC ${bdr.dFvc >= 0 ? '+' : ''}${(bdr.dFvc * 1000).toFixed(0)} mL (${legacy ? `${bdr.fvcPctBase >= 0 ? '+' : ''}${bdr.fvcPctBase.toFixed(1)}% base` : `${bdr.fvcPctPred >= 0 ? '+' : ''}${bdr.fvcPctPred.toFixed(1)}% pred`})
        </span>
        <span class="font-bold uppercase">${bdr.positive ? `Positive (${bdr.which.join(' & ')})` : 'Not significant'}</span>
      </div>`
    : '';

  $('#rp-page', root).innerHTML = `
    <div class="pointer-events-none absolute inset-0 flex items-center justify-center">
      <p class="-rotate-30 select-none whitespace-nowrap text-[34px] font-black tracking-widest text-rose-600/10">SIMULATED – NOT FOR CLINICAL USE</p>
    </div>

    <header class="flex items-start justify-between gap-4 border-b-2 border-slate-800 pb-2">
      <div class="w-[60%]">
        ${editable('institution', rep.institution, 'text-[14px] font-bold')}
        ${editable('department', rep.department, 'text-[11px] text-slate-600')}
      </div>
      <div class="text-right">
        <p class="text-[18px] font-black tracking-wide text-slate-800">SPIROMETRY</p>
        <p class="text-[10px] text-slate-500">Forced manoeuvre · Pre/Post bronchodilator</p>
        <p class="text-[10px] text-slate-500">${date} ${time}</p>
      </div>
    </header>

    <section class="mt-2 grid grid-cols-3 gap-x-4 gap-y-0.5 border-b border-slate-300 pb-2">
      ${kv('Name', editable('patientName', rep.patientName, 'font-semibold'))}
      ${kv('ID / HN', editable('patientId', rep.patientId))}
      ${kv('Date of birth', `${dob.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} <span class="text-slate-400">(calc.)</span>`)}
      ${kv('Age', `${subj.age} years`)}
      ${kv('Sex', subj.sex === 'male' ? 'Male' : 'Female')}
      ${kv('Ethnicity', ref.ethnic ? ETHNIC_GROUPS[subj.ethnicity].label : 'n/a (race-neutral)')}
      ${kv('Height', `${subj.heightCm} cm`)}
      ${kv('Weight', `${subj.weightKg} kg`)}
      ${kv('BMI', `${bmi.toFixed(1)} kg/m²`)}
      ${kv('Predicted', ref.label)}
      ${kv('Interpretation', STANDARDS[s.standard].label.replace(' · GOLD-style grades', ''))}
      ${kv('Bronchodilator', sess.post ? 'Salbutamol 400 µg, 15 min' : 'Not given')}
      ${kv('Operator', editable('operator', rep.operator))}
      ${kv('Referring physician', editable('physician', rep.physician))}
      ${kv('Scenario', `${presetById(s.settings.presetId).short}${s.settings.modified ? ' (modified)' : ''}`)}
    </section>

    <section class="mt-2">
      <table class="w-full border-collapse text-[9.5px]">
        <thead>
          <tr class="border-b border-slate-800 text-left">
            <th class="py-1 pr-1">Parameter</th><th class="pr-1">Unit</th>
            <th class="pr-1 text-right">Pred</th><th class="pr-1 text-right">LLN</th>
            <th class="pr-1 text-right">Pre</th><th class="pr-1 text-right">%Pred</th><th class="pr-1 text-right">Z</th>
            <th class="w-[33mm] px-1 text-center">${zAxisHeader()}</th>
            <th class="pr-1 text-right">Post</th><th class="pr-1 text-right">%Pred</th><th class="pr-1 text-right">Z</th>
            <th class="pr-1 text-right">Δ</th><th class="text-right">${legacy ? 'Δ%Base' : 'Δ%Pred'}</th>
          </tr>
        </thead>
        <tbody>
          ${tableParams.map((p) => reportRow(p, getCellObj(c, pre.best, p.key), getCellObj(cp, post?.best, p.key), legacy)).join('')}
        </tbody>
      </table>
      ${bdrBanner}
      <p class="mt-1 text-[8.5px] text-slate-500">Z-score plot: <span style="color:${COLORS.pre}">●</span> Pre <span style="color:${COLORS.post}">▲</span> Post; rose band = below LLN (z &lt; −1.645, dashed line); ◀/▶ = off-scale (&lt;−5 / &gt;+3). Best values per ATS/ERS 2019.${composite ? ' Curves plot the best manoeuvre (largest FEV₁ + FVC), whereas Best FEV₁ and FVC may come from different acceptable trials.' : ''}</p>
    </section>

    <section class="mt-2 grid grid-cols-5 gap-3">
      <div class="col-span-2"><p class="text-[9.5px] font-semibold">Flow–Volume (ATS 2:1)</p><div class="chart-fv-report relative h-[64mm]"><canvas id="rp-fv"></canvas></div></div>
      <div class="col-span-3"><p class="text-[9.5px] font-semibold">Volume–Time</p><div class="chart-vt-report relative h-[64mm]"><canvas id="rp-vt"></canvas></div></div>
    </section>
    <p class="text-[8.5px] text-slate-500">
      <span style="color:${COLORS.pre}">━</span> Pre (best) &nbsp;
      <span style="color:${COLORS.post}">━</span> Post-BD (best) &nbsp;
      <span style="color:${COLORS.pred}">╌</span> Predicted (${ref.label})${s.reportShowAllTrials ? ' &nbsp;·&nbsp; faint curves = other acceptable trials' : ''}
    </p>

    <section class="mt-2 grid grid-cols-2 gap-3 border-t border-slate-300 pt-2">
      <div>
        <p class="font-semibold">Test quality (ATS/ERS 2019)</p>
        <table class="mt-0.5 w-full text-[9.5px]">
          <tr class="text-slate-500"><td>Phase</td><td>Acc / Total</td><td>FEV₁</td><td>FVC</td><td>ΔFEV₁ / ΔFVC (mL)</td></tr>
          ${qualityRow('Pre', sess.pre)}
          ${sess.post ? qualityRow('Post', sess.post) : ''}
        </table>
      </div>
      <div>
        <p class="font-semibold">Technician comment</p>
        <textarea data-field="technicianComment" rows="3" class="mt-0.5 w-full rounded border border-dashed border-slate-300 bg-transparent p-1 text-[9.5px] focus:border-indigo-500 focus:outline-none" placeholder="e.g. Good effort and cooperation.">${escapeHtml(rep.technicianComment)}</textarea>
      </div>
    </section>

    <section class="mt-2 border-t border-slate-300 pt-2">
      <p class="font-semibold">Interpretation</p>
      <textarea data-field="interpretation" rows="3" class="mt-0.5 w-full rounded border border-dashed border-slate-300 bg-transparent p-1 text-[10.5px] focus:border-indigo-500 focus:outline-none">${escapeHtml(rep.interpretation)}</textarea>
      <div class="mt-3 flex justify-between text-[9.5px]">
        <span>Interpreted by: ______________________</span><span>Date: ______________</span>
      </div>
    </section>

    <footer class="mt-3 flex justify-between border-t border-slate-300 pt-1 text-[8px] text-slate-500">
      <span>© 2026 Sirot Jantharaksa, MD · PFT Simulator — simulated data for medical education, not a medical record.</span>
      <span>Page 1 / 1</span>
    </footer>`;

  $$('[data-field]', root).forEach((inp) =>
    inp.addEventListener('input', () => {
      rep[inp.dataset.field] = inp.value;
      if (inp.dataset.field === 'interpretation') rep.interpretationEdited = true;
    }));

  fv?.destroy();
  vt?.destroy();
  fv = createFvChart($('#rp-fv', root), { compact: false, dpr: 2, legend: false });
  vt = createVtChart($('#rp-vt', root), { compact: false, dpr: 2, legend: false });
  drawGraphs();
}

function kv(k, v) {
  return `<div class="flex items-center gap-1"><span class="w-[25mm] shrink-0 text-slate-500">${k}</span><span class="min-w-0 flex-1">${v}</span></div>`;
}

const Z_MIN = -5;
const Z_MAX = 3;
const zx = (z, w = 120) => ((Math.max(Z_MIN, Math.min(Z_MAX, z)) - Z_MIN) / (Z_MAX - Z_MIN)) * w;

function zAxisHeader() {
  const ticks = [-5, -4, -3, -2, -1, 0, 1, 2, 3];
  return `<svg viewBox="-8 0 136 14" class="h-[4mm] w-full">${ticks.map((t) => `<text x="${zx(t)}" y="10" font-size="7" text-anchor="middle" fill="#334155">${t}</text>`).join('')}</svg>`;
}

function zPlot(zPre, zPost) {
  if (zPre == null && zPost == null) return '';
  const lln = zx(Z_LLN);
  const marks = [];
  if (Number.isFinite(zPre)) {
    if (zPre < Z_MIN) marks.push(`<path d="M-5 6 l4 -3 v6 z" fill="${COLORS.pre}"/>`);
    else if (zPre > Z_MAX) marks.push(`<path d="M125 6 l-4 -3 v6 z" fill="${COLORS.pre}"/>`);
    else marks.push(`<circle cx="${zx(zPre)}" cy="6" r="2.8" fill="${COLORS.pre}"/>`);
  }
  if (Number.isFinite(zPost)) {
    if (zPost < Z_MIN) marks.push(`<path d="M-5 6 l4 -3 v6 z" fill="${COLORS.post}"/>`);
    else if (zPost > Z_MAX) marks.push(`<path d="M125 6 l-4 -3 v6 z" fill="${COLORS.post}"/>`);
    else marks.push(`<path d="M${zx(zPost)} 2.5 l2.9 6 h-5.8 z" fill="${COLORS.post}"/>`);
  }
  return `<svg viewBox="-8 0 136 12" class="h-[3.2mm] w-full">
    <rect x="0" y="1" width="${lln}" height="10" fill="#fecdd3" opacity="0.75"/>
    <rect x="${lln}" y="1" width="${zx(1.645) - lln}" height="10" fill="#e2e8f0" opacity="0.65"/>
    <line x1="${lln}" y1="0" x2="${lln}" y2="12" stroke="#e11d48" stroke-width="0.7" stroke-dasharray="1.8 1.4"/>
    <line x1="${zx(0)}" y1="0" x2="${zx(0)}" y2="12" stroke="#64748b" stroke-width="0.6"/>
    ${marks.join('')}</svg>`;
}

function reportRow(p, r, q, legacy) {
  const cell = (v, cls = '') => `<td class="pr-1 text-right font-mono tabular-nums ${cls}">${v}</td>`;
  const low = (x) => (x?.z != null && x.z < Z_LLN ? 'font-bold text-rose-700' : '');
  const skipDelta = ['FET', 'BEV', 'FEF50FIF50'].includes(p.key);
  let dStr = '';
  let pctStr = '';
  let pctCls = '';

  if (r?.measured != null && q?.measured != null && !skipDelta) {
    const diff = q.measured - r.measured;
    if (p.pct) {
      dStr = `${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)}pp`;
    } else if (p.unit === 'L') {
      dStr = `${diff >= 0 ? '+' : ''}${(diff * 1000).toFixed(0)}`;
    } else {
      dStr = `${diff >= 0 ? '+' : ''}${diff.toFixed(p.digits ?? 2)}`;
    }

    if (!p.pct) {
      if (!legacy) {
        if (r.pred) {
          const ppChg = (diff / r.pred) * 100;
          pctStr = `${ppChg >= 0 ? '+' : ''}${ppChg.toFixed(1)}%`;
          if ((p.key === 'FEV1' || p.key === 'FVC') && ppChg > 10) pctCls = 'font-bold text-emerald-700';
        }
      } else if (r.measured > 0) {
        const pbChg = (diff / r.measured) * 100;
        pctStr = `${pbChg >= 0 ? '+' : ''}${pbChg.toFixed(1)}%`;
        if ((p.key === 'FEV1' || p.key === 'FVC') && pbChg >= 12 && diff >= 0.2) pctCls = 'font-bold text-emerald-700';
      }
    }
  }

  return `<tr class="border-b border-slate-200">
    <td class="py-[2.5px] pr-1 font-semibold">${p.label}</td><td class="pr-1 text-slate-500">${p.unit}</td>
    ${cell(fmtParam(p, r?.pred))}${cell(fmtParam(p, r?.lln))}
    ${cell(fmtParam(p, r?.measured), low(r))}
    ${cell(fmt(r?.pctPred, 0))}${cell(fmt(r?.z, 2), low(r))}
    <td class="px-1">${p.gli ? zPlot(r?.z, q?.z) : ''}</td>
    ${cell(q ? fmtParam(p, q.measured) : '', low(q))}
    ${cell(q ? fmt(q.pctPred, 0) : '')}${cell(q ? fmt(q.z, 2) : '', low(q))}
    ${cell(dStr, 'text-[9px] text-slate-600')}<td class="text-right font-mono tabular-nums ${pctCls}">${pctStr}</td>
  </tr>`;
}

function qualityRow(label, phase) {
  const e = phase.eval;
  const d = (x) => (x == null ? '—' : (x * 1000).toFixed(0));
  const total = phase.trials.filter((t) => t.included).length;
  return `<tr><td class="font-semibold">${label}</td><td>${e.acceptableCount} / ${total}</td>
    <td class="font-bold">${phase.trials.length ? e.fev1Grade : '—'}</td><td class="font-bold">${phase.trials.length ? e.fvcGrade : '—'}</td>
    <td>${d(e.fev1Diff)} / ${d(e.fvcDiff)}</td></tr>`;
}

function drawGraphs() {
  const s = store.state;
  const curve = predictedLoop(s.subject, s.refSet);
  const pm = measure(curve);
  const pp = curvePoints(curve, pm);
  const fvSets = [line('Predicted', pp.fv, COLORS.pred, { width: 1.2, dash: [5, 4], order: 10 })];
  const vtSets = [line('Predicted', pp.vt, COLORS.pred, { width: 1.2, dash: [5, 4], order: 10 })];

  const fvDots = predictedDots(curve, pm, 'fv', { radius: 2.8 });
  const vtDots = predictedDots(curve, pm, 'vt', { radius: 2.8 });
  if (fvDots) fvSets.push(fvDots);
  if (vtDots) vtSets.push(vtDots);

  for (const [phase, color, faint] of [
    [s.session.pre, COLORS.pre, COLORS.faintPre],
    [s.session.post, COLORS.post, COLORS.faintPost],
  ]) {
    if (!phase) continue;
    const bestId = phase.eval.bestTrialId;
    if (s.reportShowAllTrials) {
      for (const t of phase.trials) {
        if (!t.included || t.id === bestId) continue;
        if (t.qc.fev1 !== 'acceptable' && t.qc.fvc !== 'acceptable') continue;
        const p = curvePoints(t.curve, t.m);
        fvSets.push(line(`Trial ${t.number}`, p.fv, faint, { width: 0.9, order: 6, hideLegend: true }));
        vtSets.push(line(`Trial ${t.number}`, p.vt, faint, { width: 0.9, order: 6, hideLegend: true }));
      }
    }
    const t = phase.trials.find((x) => x.id === bestId);
    if (!t) continue;
    const p = curvePoints(t.curve, t.m);
    fvSets.push(line(phase.bd ? 'Post' : 'Pre', p.fv, color, { width: 2.1, order: phase.bd ? 1 : 2 }));
    vtSets.push(line(phase.bd ? 'Post' : 'Pre', p.vt, color, { width: 2.1, order: phase.bd ? 1 : 2 }));
  }

  setData(fv, fvSets, { kind: 'fv' });
  setData(vt, vtSets, { kind: 'vt' });
}
