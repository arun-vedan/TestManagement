## Install Dependencies

```
npm install
```

## Run App

```
# Run in dev mode
npm run dev

# Run in prod mode
npm start
```


## Elements (OR-01, OR-02)

Elements of an application's pages, each with one to ten locators in order of
preference. A test step names an element `Page.Name` within its spec's
`application`. Every route is `keycloak.protect() → requireProjectScope() →
authorize()`, through Kong at `/api/v1/objectrepo/elements`. The legacy
`/api/v1/objectrepo` routes and their collection are unchanged.

`/api/v1/objectrepo/elements` is the only route of this service that skips
xss-clean (owner decision, 2026-12-19), so a locator such as `//td[price<10]`
is saved as typed. Mongo-sanitize still runs, and the legacy routes keep the
escaping.

| Route | Action | Does |
|---|---|---|
| `GET /` | read | The project's elements, sorted by application, page and name; `?application=`, `?page=`. |
| `POST /` | author_automation | `{ application, page, name, locators: [{ strategy, value, name? }] }`. Strategy is one of role, testId, label, text, css, xpath. 409 if the application already has `page.name`. Returns `EL-n`. |
| `GET /:elementId` | read | One element, such as `EL-3`; 404 outside the project. |
| `PUT /:elementId` | author_automation | `{ locators }`: replaces the locators. Page and name cannot change. |
| `DELETE /:elementId` | delete | Deletes. Tests that still name it get a warning on save and a 400 when queued. |
| `POST /resolve` | read | `{ application, names: ["Login.Email", …] }` → `{ elements: [{ name, locators }], missing: [names] }`, at most 500 names. automationService and the orchestrator use it. |

Create, update and delete are audited (`AUDIT_MONGO_URI`).

```sh
npm run test:unit   # no stack needed; CI runs this
npm test            # also the live suites, against Kong on :8000
```
