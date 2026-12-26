'use strict';

const { schema, groupSchema, SPEC_VERSION, STEP_KEYWORDS, ELEMENT_PATTERN } = require('./schema');
const { validateSpec, validateGroup } = require('./validate');
const { collectGroups, expandGroups } = require('./groups');
const { findReferences, NAMESPACES } = require('./references');
const { parseSpecYaml, stringifySpecYaml } = require('./yaml');

module.exports = {
  schema,
  SPEC_VERSION,
  STEP_KEYWORDS,
  ELEMENT_PATTERN,
  REFERENCE_NAMESPACES: NAMESPACES,
  groupSchema,
  validateSpec,
  validateGroup,
  collectGroups,
  expandGroups,
  findReferences,
  parseSpecYaml,
  stringifySpecYaml
};
