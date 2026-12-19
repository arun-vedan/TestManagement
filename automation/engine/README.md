# @srckube/automation-engine

The single engine that every runner embeds (AM-03): the local agent, self-hosted runners and the CI CLI will all run tests through it, so a test behaves the same wherever it runs.

| Part | File |
|---|---|
| `WebEngine` interface, `ResolvedStep`, `StepResult` | `src/types.ts` |
| Value resolution for `${env.*}`, `${data.*}`, `${secret.*}` and `${vars.*}` | `src/resolve.ts` |
| Element lookup (a static map stands in for objectRepo until AM-11) | `src/elements.ts` |
| Interpreter: validate, check capabilities, resolve, run, stop at the first failure, mask secrets | `src/interpreter.ts` |
| Playwright adapter | `src/playwright/` |

It is outside `backend/` on purpose. Backend images are built with `backend/` as the context, and none of them should carry Playwright or browsers. The step spec it runs comes from `@srckube/automation-spec` in `backend/shared/`.

```sh
npm install
npm run typecheck
npm test          # unit tests, plus Playwright tests on headless Chromium
npm run spike     # replays the login spec 20 times in a row
```
