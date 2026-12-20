// Which Claude model, and at what effort, each kind of session runs on (config.json → models, effort, fallbackModel).
// Planning and the security audit can run on the strongest model while builds and QA run on cheaper ones. Pure: no I/O.

/** A model alias (fable, opus, sonnet) or full name (claude-opus-5-5, claude-opus-5-5[1m]); never starts with "-". */
const MODEL_RE = /^[A-Za-z0-9][\w.[\]-]{0,99}$/;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** What is wrong with the config's models and efforts, one line each (empty: nothing). */
export function modelErrors(config) {
  const errors = [];
  const model = (v, where) => {
    if (v !== '' && (typeof v !== 'string' || !MODEL_RE.test(v))) errors.push(`${where}: "${v}" is not a model name (an alias like opus, or a full name)`);
  };
  model(config.model ?? '', 'model');
  model(config.fallbackModel ?? '', 'fallbackModel');
  model(config.digest?.model ?? '', 'digest.model');
  model(config.explore?.model ?? '', 'explore.model');
  for (const [kind, v] of Object.entries(config.models ?? {})) model(v, `models.${kind}`);
  for (const [kind, v] of Object.entries(config.effort ?? {})) {
    if (v !== '' && !EFFORTS.includes(v)) errors.push(`effort.${kind}: "${v}" is not one of ${EFFORTS.join(', ')}`);
  }
  return errors;
}

/**
 * The model, effort and fallback model a session of `kind` starts with. `model` falls back to config.model, then ''
 * (Claude Code's default). `resumeModel`: the model the resumed conversation ran on, which it keeps (a different
 * model can't reuse the conversation's cache). No fallback when it is the model itself, or when the model is Claude
 * Code's default, which the factory doesn't know.
 */
export function sessionModel(config, kind, resumeModel) {
  const model = resumeModel || config.models?.[kind] || config.model || '';
  const effort = config.effort?.[kind] || '';
  const fallback = model && config.fallbackModel !== model ? config.fallbackModel || '' : '';
  return { model, effort, fallback };
}

/** The `claude` arguments for it. */
export function modelArgs({ model, effort, fallback }) {
  return [
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    ...(fallback ? ['--fallback-model', fallback] : []),
  ];
}

/** How a session's model reads in the dashboard: "opus · high", "default". */
export function modelLabel({ model, effort } = {}) {
  return [model || 'default', effort].filter(Boolean).join(' · ');
}
