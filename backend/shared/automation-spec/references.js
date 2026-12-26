'use strict';

// Value references (AD-04): ${env.x}, ${data.x}, ${secret.x}, ${vars.x}.
// `$${` is a literal "${" and starts no reference.
//
// One scanner serves both the validator (which reports problems) and
// findReferences (which callers use to see what a value depends on), so the
// two can never disagree about what counts as a reference.

// params (AD-05) is valid only inside a step group, where `with` fills it.
const NAMESPACES = ['env', 'data', 'secret', 'vars', 'params'];
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/;

function scanReferences(value) {
  const refs = [];
  const problems = [];
  let i = 0;
  while (i < value.length) {
    if (value.startsWith('$${', i)) {
      i += 3;
      continue;
    }
    if (!value.startsWith('${', i)) {
      i += 1;
      continue;
    }
    const end = value.indexOf('}', i + 2);
    if (end === -1) {
      problems.push(`has an unclosed reference starting at "${value.slice(i, i + 20)}"`);
      break;
    }
    const raw = value.slice(i, end + 1);
    const inner = value.slice(i + 2, end);
    const dot = inner.indexOf('.');
    const namespace = dot === -1 ? inner : inner.slice(0, dot);
    const name = dot === -1 ? '' : inner.slice(dot + 1);
    if (!NAMESPACES.includes(namespace)) {
      problems.push(`refers to unknown namespace "${namespace}" in ${raw}; use one of ${NAMESPACES.join(', ')}`);
    } else if (!NAME_RE.test(name)) {
      problems.push(`has a malformed reference ${raw}`);
    } else {
      refs.push({ namespace, name, raw });
    }
    i = end + 1;
  }
  return { refs, problems };
}

function findReferences(value) {
  return scanReferences(value).refs;
}

module.exports = { scanReferences, findReferences, NAMESPACES };
