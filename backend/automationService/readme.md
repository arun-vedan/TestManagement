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


## Automated tests (AD-01, AD-11, AD-12, OR-03)

A test case's automated test, saved as a srckube/v1 spec. Every save makes a
new version; versions never change once saved. Every route is
`keycloak.protect() → requireProjectScope() → authorize()`, through Kong at
`/api/v1/automation/tests`. The Gherkin routes (`/api/v1/automation`,
`/getstepdef`) and their collection are unchanged.

`/api/v1/automation/tests` is the only route of this service that skips
xss-clean (owner decision, 2026-12-19), so a `<` in a step is saved as typed.
Mongo-sanitize still runs, and the Gherkin routes keep the escaping.

| Route | Action | Does |
|---|---|---|
| `GET /` | read | The latest version of every test in the project, without specs. |
| `GET /usage?application=&element=` | read | Test cases whose latest version uses the element: `[{ testCaseId, version }]`. |
| `GET /:testCaseId` | read | The latest version with its spec; 404 when the case has none. |
| `GET /:testCaseId/versions` | read | All versions, newest first, without specs. |
| `GET /:testCaseId/versions/:version` | read | One version with its spec. |
| `POST /:testCaseId/versions` | author_automation | `{ spec, baseVersion }`. `baseVersion` is the version the edit started from (0 for the first). 400 for an invalid spec or one for another case; 404 if testRepoService has no such case in the project; 409 if someone saved since `baseVersion`. 201 `{ data, warnings }`: warnings name elements the object repository lacks. |

A save asks testRepoService for the test case and objectRepo for the elements,
forwarding the caller's own token (`testRepoService`, `objectRepoService` env
vars). If testRepoService cannot be reached the save is 502; if objectRepo
cannot, the save succeeds with the warning "Elements could not be checked".
Saves are audited (`AUDIT_MONGO_URI`).

```sh
npm run test:unit   # no stack needed; CI runs this
npm test            # also the live suites, against Kong on :8000
```
