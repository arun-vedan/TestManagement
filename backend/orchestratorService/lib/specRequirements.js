// What a spec needs before it can run: its step keywords, the elements it
// names, and the env, data and secret names it references. The job routes
// check a queued job carries all of it, so a run never fails for want of a
// value the user could have been told about when queueing.

const { findReferences } = require('@srckube/automation-spec');

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}

function specRequirements(spec) {
  const keywords = [];
  const elements = new Set();
  const names = { env: new Set(), data: new Set(), secret: new Set(), vars: new Set(), params: new Set() };
  for (const step of spec.steps || []) {
    const keyword = Object.keys(step)[0];
    keywords.push(keyword);
    const body = step[keyword];
    if (body && typeof body.element === 'string') elements.add(body.element);
    for (const text of strings(body)) for (const ref of findReferences(text)) names[ref.namespace].add(ref.name);
  }
  return { keywords, elements, env: names.env, data: names.data, secrets: names.secret, vars: names.vars };
}

module.exports = { specRequirements };
