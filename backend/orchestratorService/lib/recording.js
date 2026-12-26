// RC-01: the recorder's result, sent by the agent as base64 JSON so the
// security stack cannot alter what was typed. Checked here before it is kept:
// a valid srckube/v1 spec, new elements the object repository will accept,
// and data samples as { column, value }.

const { validateSpec } = require('@srckube/automation-spec');

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const COLUMN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const STRATEGIES = ['role', 'testId', 'label', 'text', 'css', 'xpath'];
const MAX_ELEMENTS = 200;
const MAX_SAMPLES = 200;
const MAX_NOTES = 100;

const isText = (v, max) => typeof v === 'string' && v.length <= max;
const isLocator = (l) =>
  l && typeof l === 'object' && STRATEGIES.includes(l.strategy) && isText(l.value, 2000) && l.value.length > 0 && (l.name === undefined || isText(l.name, 500));

/** { recording } or { error }. */
function decodeRecording(base64) {
  if (typeof base64 !== 'string' || base64.length === 0) return { error: 'A finished recording needs recordingBase64' };
  let r;
  try {
    r = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  } catch (err) {
    return { error: 'recordingBase64 must be base64-encoded JSON' };
  }
  if (!r || typeof r !== 'object') return { error: 'recordingBase64 must hold an object' };
  const validation = validateSpec(r.spec);
  if (!validation.valid) return { error: `The recorded spec is not a valid srckube/v1 spec: ${validation.errors.map((e) => `${e.path} ${e.message}`).join('; ')}` };
  const newElements = r.newElements === undefined ? [] : r.newElements;
  const elementsOk =
    Array.isArray(newElements) &&
    newElements.length <= MAX_ELEMENTS &&
    newElements.every((e) => e && NAME.test(e.page) && NAME.test(e.name) && Array.isArray(e.locators) && e.locators.length >= 1 && e.locators.length <= 10 && e.locators.every(isLocator));
  if (!elementsOk) return { error: 'newElements must be a list of { page, name, locators } with names of letters, digits and _ and 1 to 10 locators' };
  const samples = r.samples === undefined ? [] : r.samples;
  const samplesOk = Array.isArray(samples) && samples.length <= MAX_SAMPLES && samples.every((s) => s && COLUMN.test(s.column) && isText(s.value, 2000));
  if (!samplesOk) return { error: 'samples must be a list of { column, value } with column names of letters, digits and _' };
  const texts = (v) => (v === undefined ? [] : v);
  const notes = texts(r.notes);
  const fragile = texts(r.fragile);
  if (!Array.isArray(notes) || notes.length > MAX_NOTES || !notes.every((n) => isText(n, 500))) return { error: 'notes must be a list of short texts' };
  if (!Array.isArray(fragile) || fragile.length > MAX_ELEMENTS || !fragile.every((n) => isText(n, 300))) return { error: 'fragile must be a list of element names' };
  return {
    recording: {
      spec: r.spec,
      newElements: newElements.map((e) => ({ page: e.page, name: e.name, locators: e.locators.map((l) => ({ strategy: l.strategy, value: l.value, ...(l.name !== undefined ? { name: l.name } : {}) })) })),
      samples: samples.map((s) => ({ column: s.column, value: s.value })),
      notes,
      fragile
    }
  };
}

module.exports = { decodeRecording };
