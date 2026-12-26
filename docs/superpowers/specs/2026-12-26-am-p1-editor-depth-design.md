# Automation Phase 1, slice 3: editor depth (AD-04, AD-05, AD-06, AD-07)

**Status:** approach chosen by me under the 2026-12-26 programme brief. Stacked on `feat/am-p1-record-from-case`.
**Requirements:**
- AD-04: parameters accept literals, dataset columns, environment variables, secrets and values captured by earlier steps.
- AD-05: reusable step groups ("Log in as admin") build on the existing shared steps and take parameters.
- AD-06: assertions on value, attribute, count, URL and title (visual comparison stays Should, Phase 2).
- AD-07: explicit waits as an advanced option.

Every new keyword is additive (GR-7): every stored spec stays valid. Each one is supported by the schema, the engine and the browser lint.

## Spec additions (backend/shared/automation-spec)
| Keyword / option | Shape | Meaning |
|---|---|---|
| `expect.value` | `{ element, value: "text" }` | The field's current value equals the text. |
| `expect.attribute` | `{ element, attribute: { name, equals } }` | The element's attribute equals the text. |
| `expect.count` | `{ element, count: n }` | The element's locator matches exactly n elements (0 is allowed). |
| `expectUrl` | `{ equals }` or `{ contains }` | The page URL. Auto-waits up to the step timeout. |
| `expectTitle` | `{ equals }` or `{ contains }` | The page title. Auto-waits. |
| `wait` | `{ element, until: visible \| hidden \| enabled, timeoutSeconds? (1–300) }` or `{ seconds (0.1–60) }` | An explicit wait. Advanced. |
| `capture` | `{ element, as, attribute? }` | Saves the element's text (or attribute) into `${vars.<as>}` for later steps (AD-04). |
| `useGroup` | `{ group: "SS-12", with?: [{ name, value }] }` | Runs the automated steps of shared step SS-12 here, with its parameters (AD-05). |
| `${params.x}` | a new reference namespace | Valid only inside a group's own steps; filled from `with`. |

`expect` keeps "exactly one of" over `visible, contains, value, attribute, count`.

## Step groups (AD-05): my ruling, for the owner to check
- **A group is the automation of a shared step.** automationService stores versions keyed by `SS-n`, alongside tests keyed by `TC-n`: `/api/v1/automation/tests/groups/:sharedStepId/versions` (under the prefix already exempt from the "<" escaping, so no new exemption), the same save and baseVersion rules, and a `params` list.
- **Expansion happens at queue time in the orchestrator**: `expandGroups(spec, fetchGroup)` in the shared spec package. Each `useGroup` is replaced by the group's latest steps, with `${params.x}` substituted from `with`.
  - Nested groups expand to a depth of 3. A cycle is refused with 400.
  - The job snapshots the expanded steps, so the engine and agent are unchanged. Results show the group's steps as ordinary sentences.
  - A group is stored as `{ spec: 'srckube/v1', group: 'SS-n', application, params: [names], steps }` and checked by a new `validateGroup`. `${params.x}` is refused in a test's own steps and must be declared in a group's.
- Considered:
  - expansion at queue time (chosen);
  - expansion in the engine, which needs a group resolver on every runner;
  - copying the steps at save time, which breaks "reusable".
- Cost if wrong: a group change reaches every test's next run (wanted), and results show expanded steps rather than one collapsed group step.
- `useGroup` inside a test runs only through the orchestrator, which expands it. The terminal agent's inline runs refuse it.

## Editor (frontend)
- **Parameter picker** (AD-04). Each value field gets an "Insert value" menu:
  - Data: the bound dataset's columns;
  - Environment: the chosen environment's variables and `baseUrl`;
  - Secret: the environment's secret names;
  - Variable: names saved by earlier `capture` or `apiRequest.save` steps;
  - inside a group, Parameter.
  - It inserts `${ns.name}` at the cursor. Free typing still works.
- **New keyword rows:** Expect gets the checks value, attribute and count. Check URL, Check title and Capture are new rows. Wait and Use group sit behind an "Advanced" switch.
- **Groups editor:** the shared step dialog gains an "Automation" section with the same StepEditorDialog in group mode (params list, no testCase).
- **Lint** additions:
  - `${params.x}` outside a group, or not declared;
  - a `useGroup` naming an unknown group, or missing a parameter;
  - `wait.seconds` over 10 warns "prefer waiting for an element";
  - `expect.count` with a negative number.

## Engine (automation/engine)
- `expect` gains `value`, `attribute` and `count` variants.
- New ResolvedSteps: `expectUrl`, `expectTitle`, `wait` (for an element, or a sleep), and `capture`.
- Playwright: `expect(locator).toHaveValue / toHaveAttribute / toHaveCount`, `page.waitForURL`-style polling for url/title, `locator.waitFor({ state })`, and `textContent` / `getAttribute` for capture.
- The interpreter writes captures into the run's vars, which later steps resolve.
- Capabilities gain each new `keyword:*`.

## Rulings (mine, for the owner to check)
1. Groups are the automation of shared steps, expanded at queue time (above).
2. `wait.seconds` is allowed but capped at 60 and linted. Cost: a fixed sleep can still make tests slow or flaky; lint nudges authors away from it.
3. `expect.count` counts the element's FIRST locator only, the same locator a step would use. Cost: a fallback locator's count is not considered.
4. The new keywords are web-only. A spec using them on the Selenium engine is refused by lint until slice 10.

## Changes after the browser check and the whole-branch review (2026-12-26)
- **Browser check:** a Use group step read as its bare SS id in the steps list; it now reads by the shared step's title.
- **Review I1:** the group editor threw away unsaved edits when its parent re-rendered (a new but equal `group`
  object reset the editor). The reset is now keyed on the group's values.
- **Review I2:** with dataset columns known, `${data.x}` stopped warning although runs from the editor carry no data
  row yet. The warning is back (slice 4 makes runs carry rows); a missing column is still named.
- **Review I3:** deleting a shared step left its group expanding in tests. Reading a group now checks its shared step
  still exists; if not, queueing a test that uses it fails with "Shared step SS-n was deleted…".
- Minors fixed: expansion capped at 1000 steps; the job records which version of each group ran (`groupVersions`); a
  group cannot use itself (refused at save, and not offered in its own picker); the wait-seconds field stays in range.
- **Not built, recorded for the owner:** the planned lint rules "expect.count negative" (the field clamps at 0 and the
  schema refuses negatives) and "new keywords refused on Selenium" (there is no Selenium engine until slice 10, which
  must add it).
