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
// The first eight are the original v1 keywords; the rest were added in Phase 1
// (AD-04 – AD-07) without changing them, so every stored spec stays valid (GR-7).
const STEP_KEYWORDS = ['open', 'click', 'fill', 'select', 'press', 'expect', 'apiRequest', 'expectValue', 'expectUrl', 'expectTitle', 'wait', 'capture', 'useGroup'];
const WAIT_STATES = ['visible', 'hidden', 'enabled'];
const IDENT_PATTERN = '^[A-Za-z_][A-Za-z0-9_]*$';
const GROUP_PATTERN = '^SS-[0-9]+$';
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
    properties: {
      element,
      visible: { const: true },
      contains: text,
      // AD-06: the field's current value (may be empty), an attribute, how many match.
      value: { type: 'string' },
      attribute: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'equals'],
        properties: { name: text, equals: { type: 'string' } }
      },
      count: { type: 'integer', minimum: 0 }
    },
    ...exactlyOneOf(['visible', 'contains', 'value', 'attribute', 'count'])
  },
  // AD-06: the page's URL and title, auto-waited.
  expectUrl: {
    type: 'object',
    additionalProperties: false,
    properties: { equals: text, contains: text },
    ...exactlyOneOf(['equals', 'contains'])
  },
  expectTitle: {
    type: 'object',
    additionalProperties: false,
    properties: { equals: { type: 'string' }, contains: text },
    ...exactlyOneOf(['equals', 'contains'])
  },
  // AD-07: an explicit wait, for an element's state or a number of seconds.
  wait: {
    type: 'object',
    additionalProperties: false,
    properties: {
      element,
      until: { enum: WAIT_STATES },
      timeoutSeconds: { type: 'number', minimum: 1, maximum: 300 },
      seconds: { type: 'number', minimum: 0.1, maximum: 60 }
    },
    dependentRequired: { element: ['until'], until: ['element'], timeoutSeconds: ['element'] },
    ...exactlyOneOf(['element', 'seconds'])
  },
  // AD-04: the element's text (or one attribute) saved as ${vars.<as>}.
  capture: {
    type: 'object',
    additionalProperties: false,
    required: ['element', 'as'],
    properties: { element, as: { type: 'string', pattern: IDENT_PATTERN }, attribute: text }
  },
  // AD-05: the automated steps of shared step SS-n, with its parameters.
  useGroup: {
    type: 'object',
    additionalProperties: false,
    required: ['group'],
    properties: {
      group: { type: 'string', pattern: GROUP_PATTERN },
      with: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'value'],
          properties: { name: { type: 'string', pattern: IDENT_PATTERN }, value: { type: 'string' } }
        }
      }
    }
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

// AD-05: a step group, the automation of a shared step. Same steps; no test
// case; the parameters its steps may use as ${params.x}.
const groupSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://srckube.dev/schemas/automation-spec/v1-group.json',
  title: 'srckube automation step group v1',
  type: 'object',
  additionalProperties: false,
  required: ['spec', 'group', 'application', 'params', 'steps'],
  properties: {
    spec: { const: SPEC_VERSION },
    group: { type: 'string', pattern: GROUP_PATTERN },
    application: text,
    params: { type: 'array', items: { type: 'string', pattern: IDENT_PATTERN }, uniqueItems: true },
    steps: schema.properties.steps
  }
};

module.exports = { schema, groupSchema, SPEC_VERSION, STEP_KEYWORDS, ELEMENT_PATTERN, GROUP_PATTERN };
