# @srckube/automation-spec

Step spec v1 for the automation module (AM-02): the JSON Schema, a validator that reports field-level errors, and a YAML serialiser that round-trips.

It sits beside service-core so that backend services (automationService, the orchestrator) can depend on it with `file:../shared/automation-spec`, and the engine in `automation/engine` can depend on it without either side pulling in Playwright.

```yaml
spec: srckube/v1
testCase: TC-12          # minted by srckube; results bind on this
application: web-shop    # carries the engine; the spec never names one
steps:
  - open: { url: "${env.baseUrl}/login" }
  - fill: { element: Login.Email, value: "${data.email}" }
  - click: { element: Login.SignIn }
  - expect: { element: Home.Banner, contains: "Welcome" }
```

## API

| Export | Does |
|---|---|
| `validateSpec(obj)` | `{ valid, errors: [{ path, message }] }`. Paths are dotted, such as `steps[2].fill.element`. |
| `parseSpecYaml(text)` | `{ spec, errors }`. YAML errors have `path: 'yaml'`. `spec` is `null` unless the document is valid. |
| `stringifySpecYaml(spec)` | Canonical YAML: one step per line, in flow style. |
| `findReferences(str)` | The `${env.*}`, `${data.*}`, `${secret.*}` and `${vars.*}` references in a value. |
| `schema`, `SPEC_VERSION`, `STEP_KEYWORDS` | The schema and constants. |

## Rules

- Each step has exactly one keyword: `open`, `click`, `fill`, `select` (an option by its label), `press` (Enter, Tab or Escape in an element), `expect`, `apiRequest` or `expectValue`.
- Elements are names in `Page.Element` form, never selectors.
- `$${` writes a literal `${`.
- YAML comments are not kept: the database is the source of truth, and YAML is a view of it.

Run `npm test`.
