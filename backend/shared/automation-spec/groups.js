'use strict';

// AD-05: step groups are expanded where a run is queued, so engines and
// runners only ever see plain steps. collectGroups names the groups a spec (or
// a group) uses directly; the caller fetches them, then expandGroups replaces
// each useGroup by the group's steps with ${params.x} filled from `with`.

const MAX_DEPTH = 3;
// A job is one document: wide groups nested three deep must not blow it up.
const MAX_STEPS = 1000;

function collectGroups(doc) {
  const ids = [];
  for (const step of (doc && doc.steps) || []) {
    if (step && step.useGroup && typeof step.useGroup.group === 'string' && !ids.includes(step.useGroup.group)) ids.push(step.useGroup.group);
  }
  return ids;
}

function fillParams(node, values) {
  if (typeof node === 'string') {
    return node.replace(/(\$?)\$\{params\.([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, escape, name) => (escape ? whole : values.has(name) ? values.get(name) : whole));
  }
  if (Array.isArray(node)) return node.map((v) => fillParams(v, values));
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fillParams(v, values)]));
  return node;
}

/** { spec, errors }: spec has no useGroup left when errors is empty. groups: Map of 'SS-n' → group document. */
function expandGroups(spec, groups) {
  const errors = [];
  const expand = (steps, depth, chain, application) => {
    const out = [];
    for (const step of steps) {
      if (!step || !step.useGroup) {
        out.push(step);
        continue;
      }
      const id = step.useGroup.group;
      if (chain.includes(id)) {
        errors.push(`Step group ${id} uses itself (${[...chain, id].join(' → ')})`);
        continue;
      }
      if (depth >= MAX_DEPTH) {
        errors.push(`Step groups are nested deeper than ${MAX_DEPTH} at ${[...chain, id].join(' → ')}`);
        continue;
      }
      const group = groups.get(id);
      if (!group) {
        errors.push(`${id} has no automated steps yet`);
        continue;
      }
      if (group.application !== application) {
        errors.push(`${id} is automated for ${group.application}, not ${application}`);
        continue;
      }
      const values = new Map((step.useGroup.with || []).map((w) => [w.name, w.value]));
      const missing = (group.params || []).filter((p) => !values.has(p));
      if (missing.length > 0) {
        errors.push(`${id} needs the parameter ${missing.join(', ')}`);
        continue;
      }
      out.push(...expand(fillParams(group.steps, values), depth + 1, [...chain, id], application));
    }
    return out;
  };
  const steps = expand(spec.steps || [], 0, [], spec.application);
  if (steps.length > MAX_STEPS) errors.push(`The test expands to ${steps.length} steps with its groups, more than ${MAX_STEPS} steps`);
  return { spec: { ...spec, steps }, errors };
}

module.exports = { collectGroups, expandGroups, MAX_DEPTH, MAX_STEPS };
