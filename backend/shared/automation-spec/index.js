'use strict';

const { schema, SPEC_VERSION, STEP_KEYWORDS, ELEMENT_PATTERN } = require('./schema');
const { validateSpec } = require('./validate');
const { findReferences, NAMESPACES } = require('./references');

module.exports = {
  schema,
  SPEC_VERSION,
  STEP_KEYWORDS,
  ELEMENT_PATTERN,
  REFERENCE_NAMESPACES: NAMESPACES,
  validateSpec,
  findReferences
};
