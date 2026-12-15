/**
 * Tab 1 — Lung Volumes & Capacities.
 * Interactive physiological spirogram driven by the current Subject and selectable
 * disease phenotypes (Normal, COPD, Asthma, IPF, Chest Wall / Neuromuscular, Obesity),
 * with volume bands, capacity brackets, spirometry measurability overlay, and full
 * 4-compartment disease comparison.
 */
import { store } from '../state.js';
import { buildMechanics } from '../core/model.js';
import { presetById, settingsFromPreset } from '../core/presets.js';
import { $, $$, fmt } from '../ui/dom.js';

const DISEASES = [
  { id: 'normal', label: 'Normal', short: 'Normal',
    note: 'Balanced chest-wall outward recoil and lung inward recoil set FRC at ~45–50 % of TLC; RV/TLC ~20–35 % depending on age.' },
  { id: 'copd', label: 'COPD / Emphysema', short: 'COPD',
    note: 'Loss of elastic recoil + airway collapse → hyperinflation (TLC ↑, FRC ↑) and air trapping (RV ↑↑, RV/TLC > 50 %). IC and IC/TLC fall markedly.' },
  { id: 'asthma', label: 'Asthma', short: 'Asthma',
    note: 'Airway narrowing raises RV and FRC (gas trapping) with mild or normal TLC elevation; partially reversible after bronchodilator.' },
  { id: 'ipf', label: 'ILD / IPF (Parenchymal)', short: 'ILD / IPF',
    note: 'Stiff, fibrotic lungs pull inward strongly → TLC, VC, FRC, and RV all fall roughly in proportion (preserved RV/TLC ~25–38 %).' },
  { id: 'chestwall', label: 'Chest wall / Neuromuscular', short: 'Neuromuscular',
    note: 'Weak inspiratory and expiratory muscles limit both maximal inspiration (TLC ↓, IRV ↓) and emptying (RV preserved or slightly ↑, RV/TLC ↑).' },
  { id: 'obesity', label: 'Obesity', short: 'Obesity',
    note: 'Chest-wall and abdominal mass loading reduces outward recoil → hallmark drop in FRC and ERV (breathing near RV) with preserved TLC, RV, and near-normal VC.' },
];

const ITEMS = {
  TV: { name: 'Tidal volume', kind: 'volume', spiro: true, color: '#38bdf8',
    def: 'Volume inspired or expired with each normal quiet breath.',
    note: 'About 6–8 mL/kg ideal body weight (~0.5 L). Measured during quiet breathing on the spirometer.' },
  IRV: { name: 'Inspiratory reserve volume', kind: 'volume', spiro: true, color: '#818cf8',
    def: 'Extra volume that can be inspired from end-tidal inspiration up to TLC.',
    note: 'Falls when tidal volume rises (exercise), when TLC is reduced (restriction), or when FRC rises in hyperinflation.' },
  ERV: { name: 'Expiratory reserve volume', kind: 'volume', spiro: true, color: '#34d399',
    def: 'Extra volume that can be expired from end-tidal expiration (FRC) down to RV.',
    note: 'Characteristically reduced in obesity (FRC falls toward RV), causing tidal breathing near closing volume.' },
  RV: { name: 'Residual volume', kind: 'volume', spiro: false, color: '#94a3b8',
    def: 'Gas remaining in the lungs after a maximal expiration.',
    note: 'Cannot be exhaled, so spirometry cannot measure it. Rises markedly with gas trapping (COPD, asthma) and with age.' },
  IC: { name: 'Inspiratory capacity', kind: 'capacity', parts: ['TV', 'IRV'], spiro: true,
    def: 'IC = TV + IRV: maximal volume inspired from resting end-expiration (FRC) to TLC.',
    note: 'A falling IC/TLC ratio (< 25 %) reflects severe hyperinflation in COPD and predicts exercise dyspnoea.' },
  FRC: { name: 'Functional residual capacity', kind: 'capacity', parts: ['ERV', 'RV'], spiro: false,
    def: 'FRC = ERV + RV: volume at end of quiet expiration, where lung inward recoil balances chest-wall outward recoil.',
    note: 'Contains RV, so it requires body plethysmography, nitrogen washout or helium dilution. Elevated in COPD; reduced in obesity and ILD.' },
  VC: { name: 'Vital capacity (FVC / SVC)', kind: 'capacity', parts: ['IRV', 'TV', 'ERV'], spiro: true,
    def: 'VC = IRV + TV + ERV: maximal volume exhaled after a maximal inspiration (FVC forcefully, SVC slowly).',
    note: 'A low FVC suggests restriction or gas trapping (pseudo-restriction) — confirm true restriction with TLC < LLN.' },
  TLC: { name: 'Total lung capacity', kind: 'capacity', parts: ['IRV', 'TV', 'ERV', 'RV'], spiro: false,
    def: 'TLC = VC + RV: total gas volume in the lungs after a maximal inspiration.',
    note: 'Gold-standard definition of restriction is TLC < LLN; hyperinflation is TLC > ULN. Requires plethysmography or gas dilution.' },
};

const VOLUME_ORDER = ['RV', 'ERV', 'TV', 'IRV']; // bottom → top

let root;
let selected = 'VC';
let activeDisease = 'normal';
let showMeasurable = false;
let showNormalRef = true;

/** Compute full self-consistent volume subdivisions for a disease preset. */
function getVolumes(subject, diseaseId, refSet) {
  const preset = presetById(diseaseId);
  const settings = preset.id === diseaseId
    ? settingsFromPreset(diseaseId)
    : settingsFromPreset('normal');
  const mech = buildMechanics(subject, settings, { refSet });

  if (mech.volumes && Number.isFinite(mech.volumes.erv) && Number.isFinite(mech.volumes.irv)) {
    const v = mech.volumes;
    return {
      RV: v.rv,
      ERV: v.erv,
      TV: v.tv,
      IRV: v.irv,
      IC: v.ic,
      FRC: v.frc,
      VC: v.vc,
      TLC: v.tlc,
      rvTlc: v.rvTlc ?? v.rv / v.tlc,
      icTlc: v.icTlc ?? v.ic / v.tlc,
    };
  }

  // Fallback derivation if buildMechanics doesn't expose full subdivisions yet
  const tlc = mech.tlc;
  const vc = mech.vc;
  const rv = mech.rv;
  const tv = Math.min(0.55, Math.max(0.35, 0.007 * (subject.weightKg || 65)));
  let ervFrac = 0.28;
  if (diseaseId === 'obesity') ervFrac = 0.1;
  else if (diseaseId === 'copd') ervFrac = 0.24;
  else if (diseaseId === 'ipf') ervFrac = 0.25;
  else if (diseaseId === 'chestwall') ervFrac = 0.2;
  const erv = Math.max(0.2, Math.min(vc - tv - 0.3, vc * ervFrac));
  const irv = Math.max(0.25, vc - tv - erv);
  const frc = rv + erv;
  const ic = tv + irv;
  return { RV: rv, ERV: erv, TV: tv, IRV: irv, IC: ic, FRC: frc, VC: vc, TLC: tlc, rvTlc: rv / tlc, icTlc: ic / tlc };
}

export function mount(el) {
  root = el;
  el.innerHTML = `
  <div class="mb-5">
    <h2 class="h2">Lung Volumes &amp; Capacities</h2>
    <p class="lead">Four non-overlapping <b>volumes</b> sum to four <b>capacities</b>. Switch diseases to see how hyperinflation, gas trapping, stiffness, weakness, and obesity shift the spirogram and resting FRC.</p>
  </div>
  <div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
    <div class="card card-pad lg:col-span-8">
      <div class="mb-3 flex flex-wrap items-center gap-1.5" id="vol-diseases">
        ${DISEASES.map((d) => `<button class="chip" data-disease="${d.id}" aria-pressed="${d.id === activeDisease}">${d.short}</button>`).join('')}
      </div>
      <div class="mb-3 flex flex-wrap items-center gap-4 text-xs text-slate-700">
        <label class="flex cursor-pointer items-center gap-1.5 font-medium">
          <input id="vol-measurable" type="checkbox" /> Show what spirometry can measure
        </label>
        <label class="flex cursor-pointer items-center gap-1.5 font-medium">
          <input id="vol-ref" type="checkbox" checked /> Show Normal TLC / FRC / RV lines
        </label>
        <span id="vol-header-meta" class="ml-auto text-xs text-slate-500"></span>
      </div>
      <div class="overflow-x-auto"><svg id="vol-svg" viewBox="0 0 840 410" class="w-full min-w-[640px]" role="img" aria-label="Spirogram of lung volumes and capacities"></svg></div>
      <div class="mt-3 flex flex-wrap gap-1.5" id="vol-chips"></div>
      <p id="vol-disease-note" class="callout-info mt-3 text-xs"></p>
    </div>
    <div class="space-y-4 lg:col-span-4">
      <div class="card card-pad" id="vol-info"></div>
      <div class="card card-pad" id="vol-ratios"></div>
      <div class="card card-pad">
        <h3 class="card-title mb-2">Measured by</h3>
        <table class="tbl text-xs">
          <thead><tr><th>Method</th><th>Measures</th></tr></thead>
          <tbody>
            <tr><td class="font-medium">Spirometry</td><td>TV, IRV, ERV, IC, VC (FVC/SVC), FEV₁, flows</td></tr>
            <tr><td class="font-medium">Body plethysmography</td><td>FRC (thoracic gas volume) → RV, TLC; includes trapped gas</td></tr>
            <tr><td class="font-medium">Gas dilution / N₂ washout</td><td>FRC (communicating gas only) → RV, TLC</td></tr>
          </tbody>
        </table>
        <p class="mt-2 text-xs text-slate-500">Plethysmography exceeds gas dilution in severe COPD because poorly ventilated, trapped gas is still compressed by Boyle's law.</p>
      </div>
    </div>
  </div>

  <div class="card card-pad mt-5">
    <div class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <h3 class="h3">How disease changes lung volume compartments</h3>
      <p class="text-xs text-slate-500">Illustrative, for the Simulator's current Subject (<span id="vol-subject"></span>) · click any row to inspect above</p>
    </div>
    <div class="mb-3 flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
      <span><span class="inline-block h-2.5 w-3 rounded-sm bg-slate-400"></span> RV (not exhaled)</span>
      <span><span class="inline-block h-2.5 w-3 rounded-sm bg-emerald-400"></span> ERV</span>
      <span><span class="inline-block h-2.5 w-3 rounded-sm bg-sky-400"></span> TV</span>
      <span><span class="inline-block h-2.5 w-3 rounded-sm bg-indigo-400"></span> IRV</span>
      <span class="text-slate-400">|</span>
      <span><span class="inline-block h-3 w-0.5 bg-slate-900 align-middle"></span> FRC resting line (RV + ERV)</span>
    </div>
    <div id="vol-compare" class="space-y-2.5"></div>
    <p class="callout-info mt-4 text-xs"><b>Key patterns:</b> <b>COPD</b> raises RV, FRC and TLC (hyperinflation + air trapping) while squeezing IC/TLC. <b>ILD / IPF</b> shrinks TLC, VC, FRC and RV proportionally. <b>Neuromuscular / chest-wall</b> reduces TLC and VC while relatively preserving RV. <b>Obesity</b> selectively crushes ERV and lowers FRC toward RV with near-normal TLC and RV.</p>
  </div>`;

  $('#vol-chips', el).innerHTML = Object.entries(ITEMS)
    .map(([k, it]) => `<button class="chip" data-item="${k}">${k} <span class="font-normal opacity-70">${it.kind}</span></button>`)
    .join('');

  $('#vol-chips', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-item]');
    if (b) select(b.dataset.item);
  });
  $('#vol-diseases', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-disease]');
    if (!b) return;
    activeDisease = b.dataset.disease;
    renderAll();
  });
  $('#vol-measurable', el).addEventListener('change', (e) => {
    showMeasurable = e.target.checked;
    draw();
  });
  $('#vol-ref', el).addEventListener('change', (e) => {
    showNormalRef = e.target.checked;
    draw();
  });
  $('#vol-svg', el).addEventListener('click', (e) => {
    const g = e.target.closest('[data-item]');
    if (g) select(g.dataset.item);
  });
  $('#vol-compare', el).addEventListener('click', (e) => {
    const row = e.target.closest('[data-disease]');
    if (!row) return;
    activeDisease = row.dataset.disease;
    renderAll();
  });

  store.on('subject', renderAll);
  store.on('options', renderAll);
  renderAll();
}

export function onShow() {
  renderAll();
}

function select(k) {
  selected = k;
  draw();
  renderInfo();
}

function renderAll() {
  if (!root) return;
  $$('#vol-diseases .chip', root).forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.disease === activeDisease)));
  draw();
  renderInfo();
  renderCompare();
}

function itemValue(vols, k) {
  const it = ITEMS[k];
  return it.kind === 'volume' ? vols[k] : it.parts.reduce((s, p) => s + vols[p], 0);
}

/** Physiological tidal breath cycle (phase u in [0, 1]) with ~1:2 I:E asymmetry. */
function tidalShape(u) {
  const inspFrac = 0.36;
  if (u <= inspFrac) {
    const t = u / inspFrac;
    return 0.5 * (1 - Math.cos(Math.PI * t));
  }
  const t = (u - inspFrac) / (1 - inspFrac);
  // Smooth passive exponential-like recoil back to FRC
  return Math.pow(0.5 * (1 + Math.cos(Math.PI * t)), 1.35);
}

function draw() {
  const { subject, refSet } = store.state;
  const vols = getVolumes(subject, activeDisease, refSet);
  const norm = getVolumes(subject, 'normal', refSet);
  const diseaseObj = DISEASES.find((d) => d.id === activeDisease) ?? DISEASES[0];

  $('#vol-header-meta', root).textContent = `${diseaseObj.label} · TLC ${vols.TLC.toFixed(2)} L (${Math.round((vols.TLC / norm.TLC) * 100)}% pred)`;
  $('#vol-disease-note', root).innerHTML = `<b>${diseaseObj.label}:</b> ${diseaseObj.note}`;

  const W = 840;
  const H = 410;
  const top = 22;
  const bottom = 374;
  const left = 52;
  const traceRight = 524;
  const maxAxis = Math.max(6, Math.ceil(Math.max(vols.TLC, norm.TLC) + 0.6));
  const y = (v) => bottom - ((bottom - top) * v) / maxAxis;
  const parts = new Set(ITEMS[selected].kind === 'volume' ? [selected] : ITEMS[selected].parts);

  // Horizontal integer gridlines
  const ticks = [];
  for (let v = 0; v <= maxAxis; v++) ticks.push(v);
  const grid = ticks.map((v) =>
    `<line x1="${left}" y1="${y(v).toFixed(1)}" x2="${traceRight}" y2="${y(v).toFixed(1)}" stroke="#e2e8f0" stroke-width="${v === 0 ? 1.2 : 0.7}" />
     <text x="${left - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#475569">${v}</text>`).join('');

  // Volume bands
  let base = 0;
  let bands = '';
  for (const k of VOLUME_ORDER) {
    const it = ITEMS[k];
    const val = vols[k];
    const y1 = y(base + val);
    const y2 = y(base);
    const h = Math.max(0, y2 - y1);
    const active = parts.has(k);
    const hatch = showMeasurable && !it.spiro;
    const showText = h >= 13;
    bands += `<g data-item="${k}" class="cursor-pointer">
      <rect x="${left}" y="${y1.toFixed(1)}" width="${traceRight - left}" height="${h.toFixed(1)}" fill="${it.color}" fill-opacity="${active ? 0.34 : 0.12}" />
      ${hatch ? `<rect x="${left}" y="${y1.toFixed(1)}" width="${traceRight - left}" height="${h.toFixed(1)}" fill="url(#hatch)" />` : ''}
      ${showText ? `<text x="${left + 8}" y="${((y1 + y2) / 2 + 4).toFixed(1)}" font-size="12" font-weight="600" fill="#1e293b">${k}</text>
      <text x="${traceRight - 8}" y="${((y1 + y2) / 2 + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#475569">${val.toFixed(2)} L</text>` : ''}
    </g>`;
    base += val;
  }

  // Optional Normal reference ghost lines when viewing a disease
  let refLines = '';
  if (showNormalRef && activeDisease !== 'normal') {
    const guides = [
      { lbl: 'Normal TLC', v: norm.TLC },
      { lbl: 'Normal FRC', v: norm.FRC },
      { lbl: 'Normal RV', v: norm.RV },
    ];
    refLines = guides.map(({ lbl, v }) => `
      <line x1="${left}" y1="${y(v).toFixed(1)}" x2="${traceRight}" y2="${y(v).toFixed(1)}" stroke="#64748b" stroke-width="1.2" stroke-dasharray="4 3" />
      <text x="${left + 58}" y="${(y(v) - 3).toFixed(1)}" font-size="9.5" font-weight="600" fill="#475569">${lbl} (${v.toFixed(1)})</text>
    `).join('');
  }

  // Continuous physiological spirogram trace:
  // 2.5 tidal cycles (1:2 I:E) -> maximal inspiration to TLC -> asymmetric maximal expiration to RV -> return to FRC -> tidal
  const pts = [];
  const push = (x, v) => pts.push([x, y(v)]);
  const period = 62;
  const xInspStart = left + period * 2.5;
  const xPeakTlc = xInspStart + 52;
  const expSpan = activeDisease === 'copd' ? 140 : activeDisease === 'asthma' ? 115 : 95;
  const xMinRv = xPeakTlc + expSpan;
  const xReturnFrc = xMinRv + 44;

  // 1. Quiet tidal breathing before vital capacity manoeuvre
  for (let x = left; x <= xInspStart; x += 2) {
    const u = ((x - left) % period) / period;
    push(x, vols.FRC + vols.TV * tidalShape(u));
  }
  // 2. Maximal inspiration from current end-tidal level to TLC
  const vStartInsp = vols.FRC + vols.TV * tidalShape(((xInspStart - left) % period) / period);
  for (let x = xInspStart + 2; x <= xPeakTlc; x += 2) {
    const t = (x - xInspStart) / (xPeakTlc - xInspStart);
    const f = 0.5 * (1 - Math.cos(Math.PI * t));
    push(x, vStartInsp + (vols.TLC - vStartInsp) * f);
  }
  // 3. Maximal expiration from TLC down to RV (asymmetric exponential emptying: steep start, slow tail)
  const kExp = activeDisease === 'copd' ? 4.4 : activeDisease === 'asthma' ? 3.8 : activeDisease === 'ipf' ? 4.8 : 3.2;
  const normDenom = 1 - Math.exp(-kExp);
  for (let x = xPeakTlc + 2; x <= xMinRv; x += 2) {
    const t = (x - xPeakTlc) / (xMinRv - xPeakTlc);
    const emptied = (1 - Math.exp(-kExp * t)) / normDenom;
    push(x, vols.TLC - (vols.TLC - vols.RV) * emptied);
  }
  // 4. Return inspiration from RV back to FRC
  for (let x = xMinRv + 2; x <= xReturnFrc; x += 2) {
    const t = (x - xMinRv) / (xReturnFrc - xMinRv);
    const f = 0.5 * (1 - Math.cos(Math.PI * t));
    push(x, vols.RV + (vols.FRC - vols.RV) * f);
  }
  // 5. Resume quiet tidal breathing
  for (let x = xReturnFrc + 2; x <= traceRight - 2; x += 2) {
    const u = ((x - xReturnFrc) % period) / period;
    push(x, vols.FRC + vols.TV * tidalShape(u));
  }
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');

  // Resting FRC dashed line across trace
  const frcLine = `<line x1="${left}" y1="${y(vols.FRC).toFixed(1)}" x2="${traceRight}" y2="${y(vols.FRC).toFixed(1)}" stroke="#0f172a" stroke-width="1" stroke-dasharray="2 3" stroke-opacity="0.45" />`;

  // Capacity brackets on the right
  const caps = [
    { k: 'IC', from: vols.FRC, to: vols.TLC, x: 562 },
    { k: 'FRC', from: 0, to: vols.FRC, x: 562 },
    { k: 'VC', from: vols.RV, to: vols.TLC, x: 656 },
    { k: 'TLC', from: 0, to: vols.TLC, x: 750 },
  ];
  const brackets = caps.map(({ k, from, to, x }) => {
    const it = ITEMS[k];
    const active = selected === k;
    const hatch = showMeasurable && !it.spiro;
    const color = active ? '#4f46e5' : hatch ? '#94a3b8' : '#475569';
    const y1 = y(to) + 3;
    const y2 = y(from) - 3;
    const val = itemValue(vols, k);
    const midY = (y1 + y2) / 2;
    return `<g data-item="${k}" class="cursor-pointer">
      <rect x="${x - 6}" y="${y1.toFixed(1)}" width="80" height="${Math.max(12, y2 - y1).toFixed(1)}" fill="transparent" />
      <path d="M${x} ${y1.toFixed(1)} h8 V${y2.toFixed(1)} h-8" fill="none" stroke="${color}" stroke-width="${active ? 3 : 2}" />
      <text x="${x + 13}" y="${midY.toFixed(1)}" font-size="13.5" font-weight="700" fill="${color}">${k}</text>
      <text x="${x + 13}" y="${(midY + 14).toFixed(1)}" font-size="11" fill="${color}">${val.toFixed(2)} L</text>
      ${showMeasurable ? `<text x="${x + 13}" y="${(midY + 27).toFixed(1)}" font-size="10.5" font-weight="700" fill="${it.spiro ? '#059669' : '#e11d48'}">${it.spiro ? '✓ spiro' : '✗ body box'}</text>` : ''}
    </g>`;
  });

  $('#vol-svg', root).innerHTML = `
    <defs>
      <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="8" stroke="#e11d48" stroke-width="2" stroke-opacity="0.45" />
      </pattern>
    </defs>
    ${grid}
    <line x1="${left}" y1="${top}" x2="${left}" y2="${bottom}" stroke="#64748b" stroke-width="1.2" />
    <line x1="${left}" y1="${bottom}" x2="${traceRight}" y2="${bottom}" stroke="#64748b" stroke-width="1.2" />
    <text x="14" y="${(top + bottom) / 2}" font-size="11" fill="#475569" transform="rotate(-90 14 ${(top + bottom) / 2})" text-anchor="middle">Lung Volume (L)</text>
    <text x="${(left + traceRight) / 2}" y="${H - 8}" font-size="11" fill="#475569" text-anchor="middle">Time → (Quiet tidal breathing · Maximal inspiration to TLC · Maximal expiration to RV)</text>
    ${bands}
    ${frcLine}
    ${refLines}
    <path d="${path}" fill="none" stroke="#0f172a" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round" />
    ${showMeasurable ? `<text x="${left + 215}" y="${(y(vols.RV / 2) + 4).toFixed(1)}" font-size="11" font-weight="700" fill="#be123c">cannot be exhaled</text>` : ''}
    ${brackets.join('')}
    <text x="${W - 8}" y="${H - 8}" font-size="10" fill="#64748b" text-anchor="end">Capacities = sums of volumes</text>`;

  $$('#vol-chips .chip', root).forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.item === selected)));
}

function renderInfo() {
  const { subject, refSet } = store.state;
  const vols = getVolumes(subject, activeDisease, refSet);
  const norm = getVolumes(subject, 'normal', refSet);
  const it = ITEMS[selected];
  const val = itemValue(vols, selected);
  const normVal = itemValue(norm, selected);
  const pct = normVal > 0 ? Math.round((val / normVal) * 100) : 100;

  $('#vol-info', root).innerHTML = `
    <div class="flex items-start justify-between gap-2">
      <div>
        <p class="text-2xl font-bold text-indigo-700">${selected}</p>
        <p class="text-sm font-semibold text-slate-800">${it.name}</p>
      </div>
      <span class="${it.spiro ? 'tag-ok' : 'tag-bad'}">${it.spiro ? 'Spirometry ✓' : 'Not by spirometry'}</span>
    </div>
    <p class="mt-3 text-sm text-slate-700">${it.def}</p>
    <p class="mt-2 text-sm text-slate-600">${it.note}</p>
    <div class="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600">
      <div class="flex justify-between">
        <span>Simulated (${DISEASES.find((d) => d.id === activeDisease)?.short}):</span>
        <b class="font-mono text-slate-900">${val.toFixed(2)} L <span class="font-normal text-slate-500">(${pct}% of normal)</span></b>
      </div>
      <div class="mt-1 flex justify-between">
        <span>Normal subject ref:</span>
        <span class="font-mono">${normVal.toFixed(2)} L${it.kind === 'capacity' ? ` = ${it.parts.join(' + ')}` : ''}</span>
      </div>
    </div>`;

  const rvTlcPct = vols.rvTlc * 100;
  const icTlcPct = vols.icTlc * 100;
  $('#vol-ratios', root).innerHTML = `
    <h3 class="card-title mb-2">Key ratios · ${DISEASES.find((d) => d.id === activeDisease)?.short}</h3>
    <div class="grid grid-cols-2 gap-2 text-xs">
      <div class="rounded-lg border border-slate-200 p-2">
        <p class="text-slate-500">RV / TLC</p>
        <p class="mt-0.5 font-mono text-base font-bold ${rvTlcPct > 45 ? 'text-rose-700' : 'text-slate-800'}">${rvTlcPct.toFixed(0)} %</p>
        <p class="text-[10px] text-slate-500">Normal: ${(norm.rvTlc * 100).toFixed(0)} %</p>
      </div>
      <div class="rounded-lg border border-slate-200 p-2">
        <p class="text-slate-500">IC / TLC</p>
        <p class="mt-0.5 font-mono text-base font-bold ${icTlcPct < 30 ? 'text-rose-700' : 'text-slate-800'}">${icTlcPct.toFixed(0)} %</p>
        <p class="text-[10px] text-slate-500">Normal: ${(norm.icTlc * 100).toFixed(0)} %</p>
      </div>
    </div>`;
}

function renderCompare() {
  if (!root) return;
  const { subject, refSet } = store.state;
  $('#vol-subject', root).textContent = `${subject.age} y, ${subject.sex}, ${subject.heightCm} cm`;
  const rows = DISEASES.map((d) => ({ ...d, v: getVolumes(subject, d.id, refSet) }));
  const maxTlc = Math.max(...rows.map((r) => r.v.TLC));
  const predTlc = rows[0].v.TLC;

  $('#vol-compare', root).innerHTML = rows
    .map((r) => {
      const v = r.v;
      const w = (v.TLC / maxTlc) * 100;
      const seg = (val, bg, lbl) => {
        const pct = (val / v.TLC) * 100;
        return `<div class="flex items-center justify-center overflow-hidden whitespace-nowrap ${bg} text-[10px] font-semibold text-white" style="width:${pct.toFixed(2)}%" title="${lbl}: ${fmt(val, 2)} L">${pct >= 11 ? `${lbl} ${fmt(val, 1)}` : ''}</div>`;
      };
      const frcPct = (v.FRC / v.TLC) * 100;
      const active = r.id === activeDisease;
      return `<div data-disease="${r.id}" class="grid cursor-pointer grid-cols-12 items-center gap-2 rounded-lg p-1.5 text-xs transition ${active ? 'bg-indigo-50 ring-1 ring-indigo-300' : 'hover:bg-slate-50'}">
        <div class="col-span-12 font-medium text-slate-800 sm:col-span-3">${r.label}</div>
        <div class="col-span-12 sm:col-span-6">
          <div class="relative h-6 rounded bg-slate-100" style="width:${w.toFixed(1)}%">
            <div class="flex h-full overflow-hidden rounded">
              ${seg(v.RV, 'bg-slate-400', 'RV')}
              ${seg(v.ERV, 'bg-emerald-500', 'ERV')}
              ${seg(v.TV, 'bg-sky-400', 'TV')}
              ${seg(v.IRV, 'bg-indigo-500', 'IRV')}
            </div>
            <div class="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-slate-900" style="left:${frcPct.toFixed(2)}%" title="FRC ${fmt(v.FRC, 2)} L"></div>
          </div>
        </div>
        <div class="col-span-12 flex justify-between gap-2 font-mono text-[11px] sm:col-span-3 sm:justify-end">
          <span>TLC <b>${fmt(v.TLC, 1)}</b> <span class="text-slate-400">(${Math.round((v.TLC / predTlc) * 100)}%)</span></span>
          <span class="text-slate-600" title="RV/TLC">RV/TLC ${(v.rvTlc * 100).toFixed(0)}%</span>
        </div>
      </div>`;
    })
    .join('');
}
