'use strict';

// Step spec v1 (AM-02). The JSON Schema for what automationService stores and
// what the engine executes. Its YAML form is in yaml.js.
//
// Two rules from the requirements shape everything here:
//   WE-01 — the spec never names an engine. The application carries it.
//   AD-03 — steps name elements ("Login.SignIn"), never raw selectors.
//
// Each step is an object with exactly one key, the keyword. Dispatch is done
// with propertyNames + properties rather than a oneOf over six shapes, so a
// bad step produces one precise error instead of six branches of noise.

const SPEC_VERSION = 'srckube/v1';
const STEP_KEYWORDS = ['open', 'click', 'fill', 'select', 'press', 'expect', 'apiRequest', 'expectValue'];
const PRESS_KEYS = ['Enter', 'Tab', 'Escape'];

const ELEMENT_PATTERN = '^[A-Za-z][A-Za-z0-9_]*\\.[A-Za-z][A-Za-z0-9_]*$';

const text = { type: 'string', minLength: 1 };
const element = { type: 'string', pattern: ELEMENT_PATTERN };

// `oneOf` of single-key `required` branches = "exactly one of these keys".
const exactlyOneOf = (keys) => ({ oneOf: keys.map((k) => ({ required: [k] })) });

const stepSchemas = {
  open: {
    type: 'object',
    additionalProperties: false,
    required: ['url'],
    properties: { url: text }
  },
  click: {
    type: 'object',
    additionalProperties: false,
    required: ['element'],
    properties: { element }
  },
  fill: {
    type: 'object',
    additionalProperties: false,
    required: ['element', 'value'],
    // An empty string is a legitimate value to type (clearing a field).
    properties: { element, value: { type: 'string' } }
  },
  // Chooses an option of a <select> by its visible label (RC-02).
  select: {
    type: 'object',
    additionalProperties: false,
    required: ['element', 'option'],
    properties: { element, option: text }
  },
  // A key pressed in an element: Enter submits, Tab moves on, Escape closes (RC-02).
  press: {
    type: 'object',
    additionalProperties: false,
    required: ['element', 'key'],
    properties: { element, key: { enum: PRESS_KEYS } }
  },
  expect: {
    type: 'object',
    additionalProperties: false,
    required: ['element'],
    properties: { element, visible: { const: true }, contains: text },
    ...exactlyOneOf(['visible', 'contains'])
  },
  apiRequest: {
    type: 'object',
    additionalProperties: false,
    required: ['method', 'url'],
    properties: {
      method: { enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] },
      url: text,
      auth: text,
      headers: { type: 'object', additionalProperties: { type: 'string' } },
      body: {},
      save: {
        type: 'object',
        propertyNames: { pattern: '^[A-Za-z_][A-Za-z0-9_]*$' },
        additionalProperties: { type: 'string', pattern: '^\\$' }
      }
    }
  },
  expectValue: {
    type: 'object',
    additionalProperties: false,
    required: ['of'],
    properties: {
      of: text,
      equals: {},
      notEquals: {},
      greaterThan: { type: 'number' },
      lessThan: { type: 'number' },
      contains: { type: 'string' }
    },
    ...exactlyOneOf(['equals', 'notEquals', 'greaterThan', 'lessThan', 'contains'])
  }
};

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://srckube.dev/schemas/automation-spec/v1.json',
  title: 'srckube automation step spec v1',
  type: 'object',
  additionalProperties: false,
  required: ['spec', 'testCase', 'application', 'steps'],
  properties: {
    spec: { const: SPEC_VERSION },
    // Minted by srckube; results bind on it (RS-01).
    testCase: { type: 'string', pattern: '^TC-[0-9]+$' },
    // Carries the engine (playwright | selenium-ie), never the spec itself.
    application: text,
    steps: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        minProperties: 1,
        maxProperties: 1,
        propertyNames: { enum: STEP_KEYWORDS },
        properties: stepSchemas
      }
    }
  }
};

module.exports = { schema, SPEC_VERSION, STEP_KEYWORDS, ELEMENT_PATTERN };
