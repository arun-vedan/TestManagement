# Automation Phase 1, slice 1: the object repository screen (OR-01–OR-04)

**Status:** approach chosen by me under the 2026-12-26 programme brief ("decide, record as a ruling"). Stacked on `feat/am-p1-authoring-ui`.
**Requirements** (https://claude.ai/artifact/RwWe7YW6eH8y9TrqdtrfGp):
- OR-01 elements organised by application and page, with understandable names;
- OR-02 several ranked locators per element;
- OR-03 a change to an element reaches every test that uses it; the editor shows where it is used;
- OR-04 recording deduplicates against existing elements (already built in the recorder: `startState` loads the
  application's elements and the session reuses a match; this slice adds nothing there but a test reference in the PR).

## Why
Elements can only be created by the recorder or by raw API calls. A tester who opens the step editor for a new
application finds an empty picker and no way forward, and nobody can fix a broken locator without JSON.

**Success:** a contributor opens **Object repository** in the navigation, sees `shop → Login → Email, SignIn`, opens
`Login.SignIn`, moves its test-id locator above its CSS locator and saves. The panel says "Used by 2 tests" and lists
TC-12 step 3 "Click Login.SignIn". In the step editor for a new test they press **New element**, create `Cart.Checkout`
and it is picked straight away. A viewer sees everything read-only. A manager deleting a used element is told which
tests will break first.

## Design

### Backend
1. **automationService — usage with steps.** `GET /api/v1/automation/tests/usage?application&element` keeps its rows
   `{ testCaseId, version }` and adds `steps: [{ index, step }]`: the steps of that latest version that name the element
   (index is 0-based, the step object as stored). Additive: existing callers ignore the new key.
2. **automationService — usage counts.** `GET /api/v1/automation/tests/usage/counts?application=X` →
   `[{ element, tests }]`, counting only each test case's latest version, and only when that version is for X.
   `authorize('read')`, mounted before `/:testCaseId`. One query selecting `testCaseId, version, application,
   elementRefs` (no spec), reduced in memory.
3. **objectRepo:** no change. Create (author_automation), update locators (author_automation), delete (`delete`) and
   list already exist and are scoped.

### Frontend
| File | Holds |
|---|---|
| `api/automationApi.ts` | `createElement`, `updateElementLocators`, `deleteElement`, `getElementUsage`, `getUsageCounts`. |
| `automation/elements.ts` | `groupElements(elements)` → applications → pages → elements, sorted; `LOCATOR_STRATEGIES` with plain labels; `checkElementForm` mirroring the server rules (name/page pattern, 1–10 locators, non-empty values). Pure. |
| `Components/automation/LocatorListEditor.tsx` | Ranked locator rows: strategy select, value, accessible name (role only), move up/down, remove, add. "First is tried first" hint. |
| `Components/automation/ElementFormDialog.tsx` | New element: application (free-solo type-ahead over known applications, prefilled when given), page (free-solo over that application's pages), name, locators. Shows the server's 400/409 message. `onCreated(element)`. |
| `Components/automation/ElementDetail.tsx` | One element: name, page, application, locators (editable for `author_automation`, Save/Revert), usage ("Used by N tests", each test id linking to the test case, with its step sentences via `describeStep`), Delete for `delete` with a confirmation that lists the tests that use it. |
| `Pages/objectRepository.tsx` | Page at `/projects/:projectId/automation/elements` inside `MainLayout`: left a tree (application → page → element, with "used by N" counts per element, a filter box), right `ElementDetail`. "New element" for authors. Empty state explains the recorder and New element. |
| `Components/NavBar/MainDrawer.tsx` | Nav item "Object repository" after Workbench. |
| `Components/automation/StepEditorDialog.tsx` | A "New element" button next to the application field (authors only, disabled until an application is chosen) opens `ElementFormDialog` with that application; on create the elements query is invalidated, and if a step row asked for it, that row gets the new element. |

The tree is a nested MUI `List` (no tree-view package is installed; adding one isn't worth it for three levels).
Usage counts come per selected application (one call per application the user expands); the detail loads the full
usage when an element is opened.

### Permissions
- read: everything visible.
- author_automation: New element, locator editing.
- delete: Delete (managers and admins, the server's existing rule).

### Testing
- automationService unit (supertest + memory store): steps in usage; counts per latest version, per application, per
  project. Live (Kong): usage carries steps, counts after two saved tests, another project sees zero.
- Frontend unit: `elements.ts` grouping and form checks; API methods/URLs; LocatorListEditor reorder/add/remove;
  ElementFormDialog create, 409 message, prefilled application; ElementDetail save locators, usage with sentences, delete
  confirmation listing tests, viewer read-only; page tree + filter + empty state; StepEditorDialog creates an element and
  puts it on the row; axe check on the page.
- e2e stored/record stay green; browser check of the page and the editor's New element.

## Rulings (mine, for the owner to check)
1. **Its own page under the main navigation, not a workbench module.** The workbench is an entity grid with saved views;
   a three-level tree with a detail pane doesn't fit it. Cost if wrong: a later move into the rail (one route, one nav
   entry); the components carry over.
2. **Element identity (application, page, name) is fixed after creation; only locators are edited.** Steps refer to
   `Page.Name`, so a rename would need a new version of every test that uses it. Cost if wrong: a badly named element is
   recreated and its steps repointed by hand until a rename-with-propagation feature exists.
3. **Deleting a used element is allowed after a confirmation that lists the tests**; the server does not refuse it.
   objectRepo has no client for automationService, and adding one adds a service-to-service call and a production env
   var. Cost if wrong: an API caller can delete a used element; the tests then lint and fail with "not in the object
   repository", which is visible and recoverable by recreating it.
4. **OR-03 "a change updates every test" is met by reference**: tests store names, runs resolve locators at queue time,
   so a locator change reaches the next run of every test with no new test version. Cost if wrong: none known; a test
   cannot pin an older locator set.

## Non-goals
Rename, move between pages, custom locator strategies and frames/shadow DOM (OR-05, Phase 2), element screenshots.

## Changes after the browser check and the whole-branch review (2026-12-26)
- **Browser check:** the Saved message vanished when the page handed the saved element back (fixed, with a test); the page title sat under the fixed app bar (now offset like Reports).
- **Review I1:** the delete confirmation said "No automated test uses this element" while usage was loading or had failed. It now says "Checking…" with Delete disabled while loading, and warns that tests may use it when the check failed.
- **Review I2:** `usage` looked up each candidate test's latest version one by one. It now uses three queries whatever the number of tests.
- **Deviation:** test ids under "Used by" are plain text, not links. The workbench does not open a test case from its URL (it restores tabs from its own store), so a link would land on the list. Deep links come with a workbench change.
