'use strict';

const { schema, SPEC_VERSION, STEP_KEYWORDS, ELEMENT_PATTERN } = require('./schema');
const { validateSpec } = require('./validate');
const { findReferences, NAMESPACES } = require('./references');
const { parseSpecYaml, stringifySpecYaml } = require('./yaml');

module.exports = {
  schema,
  SPEC_VERSION,
  STEP_KEYWORDS,
  ELEMENT_PATTERN,
  REFERENCE_NAMESPACES: NAMESPACES,
  validateSpec,
  findReferences,
  parseSpecYaml,
  stringifySpecYaml
};
