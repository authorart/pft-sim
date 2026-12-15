/**
 * Session: one simulated spirometry visit — Pre phase Trials, optionally a Post phase.
 */
import { buildMechanics, simulateManoeuvre } from './model.js';
import { measure } from './measure.js';
import { judgeTrial, evaluatePhase } from './qc.js';
import { presetById } from './presets.js';
import { createRng } from './random.js';

export const MAX_TRIALS = 8;

const FAULT_KEYS = [
  'slowStart',
  'cough',
  'earlyTermination',
  'submaxInspiration',
  'glotticClosure',
  'leak',
  'extraBreath',
  'obstructedMouthpiece',
  'submaxEffort',
];

export function createSession(subject, settings, seed = Math.floor(Math.random() * 2 ** 31), { refSet = 'gli2012' } = {}) {
  return {
    subject: { ...subject },
    settings: { ...settings },
    refSet,
    seed,
    createdAt: new Date().toISOString(),
    pre: newPhase(subject, settings, false, refSet),
    post: null,
  };
}

function newPhase(subject, settings, bd, refSet = 'gli2012') {
  return { bd, mech: buildMechanics(subject, settings, { bd, refSet }), trials: [], eval: evaluatePhase([]) };
}

/** Technical-fault probabilities, worse when the effort slider is low. */
function faultOdds(settings) {
  const base = presetById(settings.presetId).technique;
  const poor = Math.max(0, (80 - settings.effort) / 80); // 0 at ≥ 80 % effort
  const scale = (p = 0) => Math.min(0.85, p + poor * 0.5);
  return {
    slowStart: scale(base.slowStart),
    cough: base.cough ?? 0,
    earlyTermination: scale(base.earlyTermination),
    submaxInspiration: scale(base.submaxInspiration),
    glotticClosure: base.glotticClosure ?? 0,
    leak: base.leak ?? 0,
    extraBreath: base.extraBreath ?? 0,
    obstructedMouthpiece: base.obstructedMouthpiece ?? 0,
    submaxEffort: scale(base.submaxEffort),
  };
}

/** Largest valid prior FVC (excluding abrupt cutoffs, leaks, extra breaths, or excluded trials) for EOFE criterion 3. */
function validPriorMaxFvc(trials) {
  const valid = trials.filter(
    (t) =>
      t.included &&
      !t.curve.artefacts.includes('earlyTermination') &&
      !t.curve.artefacts.includes('glotticClosure') &&
      !t.curve.artefacts.includes('extraBreath') &&
      !t.curve.artefacts.includes('leak') &&
      t.qc.fvc !== 'unusable',
  );
  return valid.length ? Math.max(...valid.map((t) => t.m.FVC)) : null;
}

/** Re-judge trials in sequence so EOFE criterion 3 stays accurate when trials are included/excluded. */
function rejudgePhase(phase) {
  const seen = [];
  for (const trial of phase.trials) {
    const priorMax = validPriorMaxFvc(seen);
    trial.qc = judgeTrial(trial.m, trial.curve.artefacts, priorMax, trial.curve.events);
    seen.push(trial);
  }
  phase.eval = evaluatePhase(phase.trials);
}

/**
 * Generate the next Trial in a phase.
 * @param session   Session
 * @param phaseKey  'pre' | 'post'
 * @param opts      { clean = false, artefacts = null }
 *                  artefacts can be an array of fault names (e.g. ['cough']) or an object ({ glotticClosure: 'late' })
 */
export function runTrial(session, phaseKey = 'pre', { clean = false, artefacts = null } = {}) {
  const phase = session[phaseKey];
  if (!phase || phase.trials.length >= MAX_TRIALS) return null;
  const index = phase.trials.length;
  const rng = createRng(session.seed + (phaseKey === 'post' ? 1000 : 0) + index * 7919);
  const odds = faultOdds(session.settings);

  const forced = {};
  if (Array.isArray(artefacts)) {
    for (const k of artefacts) forced[k] = true;
  } else if (artefacts && typeof artefacts === 'object') {
    Object.assign(forced, artefacts);
  }
  const hasForced = Object.keys(forced).length > 0;
  const fault = (key) => {
    if (key in forced) return forced[key];
    if (clean || hasForced) return false;
    return rng.chance(odds[key] ?? 0);
  };

  const simOpt = {
    rng,
    vcJitter: rng.normal(0, 0.012),
    kJitter: rng.normal(0, 0.03),
    driveJitter: rng.normal(0, 0.04),
    minBlow: rng.uniform(4.2, 6.8),
    maxTime: 15.5,
  };
  for (const key of FAULT_KEYS) simOpt[key] = fault(key);

  const manoeuvre = simulateManoeuvre(phase.mech, simOpt);
  const m = measure(manoeuvre);
  const priorMax = validPriorMaxFvc(phase.trials);
  const trial = {
    id: `${phaseKey}-${index + 1}`,
    number: index + 1,
    phase: phaseKey,
    curve: manoeuvre,
    m,
    qc: judgeTrial(m, manoeuvre.artefacts, priorMax, manoeuvre.events),
    included: true,
  };
  phase.trials.push(trial);
  phase.eval = evaluatePhase(phase.trials);
  return trial;
}

/** Run Trials until ≥ 3 acceptable and repeatable, or the 8-Trial maximum. */
export function autoRun(session, phaseKey = 'pre') {
  const phase = session[phaseKey];
  const added = [];
  while (phase.trials.length < MAX_TRIALS && !phase.eval.sessionComplete) {
    added.push(runTrial(session, phaseKey));
  }
  return added;
}

export function setTrialIncluded(session, phaseKey, trialId, included) {
  const phase = session[phaseKey];
  const t = phase?.trials.find((x) => x.id === trialId);
  if (!t) return;
  t.included = included;
  rejudgePhase(phase);
}

export function giveBronchodilator(session) {
  if (!session.post) session.post = newPhase(session.subject, session.settings, true, session.refSet ?? 'gli2012');
  return session.post;
}

/** Generate a complete Session in one go (used by the case trainer and the report demo). */
export function generateCompleteSession(subject, settings, { withPost = true, seed, refSet = 'gli2012' } = {}) {
  const s = createSession(subject, settings, seed, { refSet });
  autoRun(s, 'pre');
  if (withPost) {
    giveBronchodilator(s);
    autoRun(s, 'post');
  }
  return s;
}
