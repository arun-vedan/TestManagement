// AM-16 / EX-03: limits and shapes for an environment's run settings.
// Messages never repeat a refused value: it may be a secret.

const NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const ENVIRONMENT_ID_RE = /^[0-9a-f]{24}$/;
const MAX_ITEMS = 100;
const MAX_VARIABLE = 2000;
const MAX_SECRET = 4000;
const RESERVED = ['baseUrl'];

const NAME_RULE = 'a name starts with a letter and has at most 64 letters, digits, _ . or -';

function validateVariables(list) {
  if (!Array.isArray(list)) return 'variables must be a list of { name, value }';
  if (list.length > MAX_ITEMS) return `an environment holds at most ${MAX_ITEMS} variables`;
  const seen = new Set();
  for (const v of list) {
    if (!v || typeof v !== 'object' || typeof v.name !== 'string' || !NAME_RE.test(v.name)) return `Each variable needs a valid name: ${NAME_RULE}`;
    if (RESERVED.includes(v.name)) return `${v.name} is reserved: it comes from the environment's URL`;
    if (typeof v.value !== 'string') return `Variable ${v.name} needs a text value`;
    if (v.value.length > MAX_VARIABLE) return `Variable ${v.name} is longer than ${MAX_VARIABLE} characters`;
    if (seen.has(v.name)) return `Variable ${v.name} is repeated`;
    seen.add(v.name);
  }
  return null;
}

function validateSecretName(name) {
  return typeof name === 'string' && NAME_RE.test(name) ? null : `Invalid secret name: ${NAME_RULE}`;
}

function validateSecretValue(value) {
  if (typeof value !== 'string') return 'value must be text';
  if (value.length < 1 || value.length > MAX_SECRET) return `value must be 1 to ${MAX_SECRET} characters`;
  return null;
}

const secretContext = (projectId, environmentId, name) => `orchestrator:project:${projectId}:environment:${environmentId}:secret:${name}`;

/** What a person may see of an environment's settings: never a secret value. */
function publicSettings(doc, environmentId) {
  if (!doc) return { environmentId, protected: false, confirmedUrl: null, variables: [], secrets: [] };
  return {
    environmentId,
    protected: Boolean(doc.protected),
    confirmedUrl: doc.protected ? doc.url || '' : null,
    variables: Array.from(doc.variables, ({ name, value }) => ({ name, value })),
    secrets: Array.from(doc.secrets, ({ name, updatedAt, updatedBy }) => ({ name, updatedAt, updatedBy }))
  };
}

module.exports = { validateVariables, validateSecretName, validateSecretValue, secretContext, publicSettings, ENVIRONMENT_ID_RE, NAME_RE, MAX_ITEMS };
