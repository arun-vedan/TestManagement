'use strict';

// YAML form of the step spec (AM-02). The database is the source of truth;
// this is the view engineers read, paste and (later, TU-03) sync to Git.
//
// Canonical layout, so a spec always prints the same way:
//   - header keys in the order spec, testCase, application, steps;
//   - one step per line, its parameters in flow style;
//   - free-text values double-quoted, so "${env.x}", "a: b" and "true" never
//     need the reader to know YAML's plain-scalar rules. Identifier-like
//     parameters (element, method, auth) stay plain, as in the plan's example.
// Comments are not preserved: they have nowhere to live in the stored spec.

const YAML = require('yaml');
const { validateSpec } = require('./validate');

const HEADER_ORDER = ['spec', 'testCase', 'application', 'steps'];
const PLAIN_PARAMS = new Set(['element', 'method', 'auth']);
const MAX_ALIASES = 100; // the yaml default, stated so a reader sees the limit exists

function markFlow(node, paramName) {
  if (YAML.isMap(node)) {
    node.flow = true;
    for (const pair of node.items) markFlow(pair.value, YAML.isScalar(pair.key) ? pair.key.value : undefined);
  } else if (YAML.isSeq(node)) {
    node.flow = true;
    for (const item of node.items) markFlow(item, undefined);
  } else if (YAML.isScalar(node) && typeof node.value === 'string' && !PLAIN_PARAMS.has(paramName)) {
    node.type = YAML.Scalar.QUOTE_DOUBLE;
  }
}

function stringifySpecYaml(spec) {
  const ordered = {};
  for (const key of HEADER_ORDER) if (key in spec) ordered[key] = spec[key];
  for (const key of Object.keys(spec)) if (!(key in ordered)) ordered[key] = spec[key];

  const doc = new YAML.Document(ordered);
  const steps = doc.get('steps', true);
  if (YAML.isSeq(steps)) {
    for (const step of steps.items) {
      if (YAML.isMap(step)) for (const pair of step.items) markFlow(pair.value, undefined);
    }
  }
  // lineWidth 0: never fold, so each step stays on its one line.
  return doc.toString({ lineWidth: 0, minContentWidth: 0, flowCollectionPadding: true });
}

function yamlError(err) {
  const where = err.linePos && err.linePos[0] ? ` (line ${err.linePos[0].line}, column ${err.linePos[0].col})` : '';
  const first = String(err.message).split('\n')[0];
  return { path: 'yaml', message: /line \d+/.test(first) ? first : `${first}${where}` };
}

function parseSpecYaml(text) {
  const doc = YAML.parseDocument(String(text), { schema: 'core', uniqueKeys: true, prettyErrors: true });
  // Warnings include unresolved tags such as !!js/function: refuse them rather
  // than let them quietly become strings.
  const problems = [...doc.errors, ...doc.warnings];
  if (problems.length) return { spec: null, errors: problems.map(yamlError) };

  let obj;
  try {
    obj = doc.toJS({ maxAliasCount: MAX_ALIASES });
  } catch (err) {
    return { spec: null, errors: [{ path: 'yaml', message: err.message }] };
  }
  const { valid, errors } = validateSpec(obj);
  return valid ? { spec: obj, errors: [] } : { spec: null, errors };
}

module.exports = { parseSpecYaml, stringifySpecYaml };
