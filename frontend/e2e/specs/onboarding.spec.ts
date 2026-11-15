// User onboarding (Task 7) -- the two first-login journeys Home ("/") now
// decides between, driven in a real browser against the live stack:
//
//   (a) self-signup: a user who belongs to nothing lands on /welcome, names a
//       workspace and project, and arrives on that project's dashboard.
//   (b) invited without the link: an invite addressed to the user's (verified)
//       email is claimed silently on first load of "/", and the user lands on
//       the invited project at the invited role.
//
// Both personas are created with `noMembership`, because the default persona
// is a member of project 1 -- exactly the state these journeys must not start
// from. Each test logs in its own throwaway persona on a clean context; the
// suite's shared storageState is not used.
//
// Teardown: Keycloak user via deleteE2EPersona; every org and project the
// journeys create (in the browser or by API) is tracked and hard-deleted by the
// backend's fixtureCleanup, because DELETE /projects/:id only archives.
//
// Timing: resource services cache project scope (2s locally, 30s on prod), so
// every wait below is on a condition, never a fixed sleep.
import { test, expect, Page, Response } from '@playwright/test';
import axios from 'axios';
import { createE2EPersona, E2EPersona, getServiceToken } from '../auth/persona';
import { loginAsPersona } from '../support/login';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { trackProject, trackOrganization, purgeTrackedFixtures } = require('../../../backend/shared/test-utils/fixtureCleanup');

const API_BASE = process.env.E2E_API_BASE_URL || 'http://localhost:8000/api/v1';
const NO_ACCESS = "You don't have access to this project";

// Clean context: these journeys are about users with no prior session or
// membership, so the shared persona's storageState must not leak in.
test.use({ storageState: { cookies: [], origins: [] } });

// Records, from inside the page, whether the no-access text EVER appeared --
// a final-state check would miss a flash of it before the role resolves.
async function watchForNoAccess(page: Page): Promise<void> {
  await page.addInitScript((text) => {
    const w = window as any;
    w.__sawNoAccess = false;
    const check = () => {
      if (document.body && document.body.innerText.includes(text)) w.__sawNoAccess = true;
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true, characterData: true });
  }, NO_ACCESS);
}

const sawNoAccess = (page: Page) => page.evaluate(() => Boolean((window as any).__sawNoAccess));

// In-app navigation without a full reload, as the other journey specs do: a
// reload would re-run keycloak-js's login-required round trip and reset the
// no-access watcher.
async function clientSideNavigate(page: Page, url: string): Promise<void> {
  await page.evaluate((target) => {
    window.history.pushState({}, '', target);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, url);
}

async function expectDashboard(page: Page, projectId: number | string): Promise<void> {
  await page.waitForURL(new RegExp(`/projects/${projectId}/dashboard$`), { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible({ timeout: 15_000 });
  // "My work" renders only once a role has resolved (every role sees it).
  await expect(page.getByRole('heading', { name: 'My work', level: 2 })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(NO_ACCESS)).toHaveCount(0);
}

test.describe('onboarding journeys', () => {
  test.setTimeout(120_000);

  test.afterEach(() => {
    const result = purgeTrackedFixtures();
    if (!result.ok) console.warn(`[onboarding.spec] fixture purge failed: ${result.reason}`);
  });

  test('self-signup: a fresh persona opening / lands on /welcome, creates "E2E Co" / "Pilot", and arrives at /projects/<id>/dashboard with no "don\'t have access" text; /profile lists Pilot as admin', async ({
    page,
    baseURL,
  }) => {
    let persona: E2EPersona | undefined;
    const pendingTracking: Promise<void>[] = [];
    try {
      persona = await createE2EPersona('onboarding-signup', 'contributor', { noMembership: true });

      // Track what the browser creates as it is created, so a failure later in
      // the journey still tears both down.
      // The body read is async, so its promise is kept and awaited before
      // anything relies on it (the SPA navigates before it settles).
      let createdProjectId: number | undefined;
      page.on('response', (resp: Response) => {
        if (resp.request().method() !== 'POST' || resp.status() !== 201) return;
        const path = new URL(resp.url()).pathname;
        if (path !== '/api/v1/organizations' && path !== '/api/v1/projects') return;
        pendingTracking.push(
          resp.json().then((body) => {
            const doc = body?.data;
            if (!doc?._id) return;
            if (path === '/api/v1/organizations') trackOrganization(doc);
            else {
              trackProject(doc);
              createdProjectId = doc.id;
            }
          })
        );
      });

      await watchForNoAccess(page);
      await loginAsPersona(page, baseURL!, persona);

      await page.waitForURL(/\/welcome$/, { timeout: 30_000 });
      await expect(page.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible();

      const workspace = page.getByRole('textbox', { name: 'Workspace name' });
      await workspace.fill('E2E Co');
      await page.getByRole('textbox', { name: 'Project name' }).fill('Pilot');
      await page.getByRole('button', { name: 'Create workspace' }).click();

      await page.waitForURL(/\/projects\/\d+\/dashboard$/, { timeout: 30_000 });
      const projectId = Number(new URL(page.url()).pathname.split('/')[2]);
      await Promise.allSettled(pendingTracking);
      expect(createdProjectId).toBe(projectId);
      await expectDashboard(page, projectId);
      expect(await sawNoAccess(page)).toBe(false);

      await clientSideNavigate(page, '/profile');
      const pilot = page.getByRole('link', { name: /^Pilot \(/ });
      await expect(pilot).toBeVisible({ timeout: 15_000 });
      await expect(pilot.locator('xpath=..')).toContainText('Admin');
      const org = page.getByText('E2E Co', { exact: true });
      await expect(org).toBeVisible();
      await expect(org.locator('xpath=..')).toContainText('Owner');
    } finally {
      await Promise.allSettled(pendingTracking);
      if (persona) await persona.cleanup();
    }
  });

  test("invited without the link: an admin invites the persona's email by API, the persona opens / and lands on that project's dashboard; /profile shows the invited role; the project appears on /projects", async ({
    page,
    baseURL,
  }) => {
    let persona: E2EPersona | undefined;
    const runId = `${Date.now()}${Math.floor(Math.random() * 1e3)}`;
    const projectName = `E2E Invited ${runId}`;
    try {
      persona = await createE2EPersona('onboarding-invited', 'contributor', { noMembership: true });

      // The service account creates the org and project (becoming their admin)
      // and invites the persona, as backend invites.test.js does.
      const admin = axios.create({
        baseURL: API_BASE,
        headers: { Authorization: `Bearer ${await getServiceToken()}`, 'Content-Type': 'application/json' },
        timeout: 20_000,
      });
      const org = await admin.post('/organizations', { name: `E2E Invite Org ${runId}`, key: `e2e-inv-${runId}` });
      trackOrganization(org.data.data);
      const proj = await admin.post('/projects', {
        name: projectName,
        key: `EI${runId.slice(-4)}`,
        organizationId: org.data.data._id,
      });
      trackProject(proj.data.data);
      const projectId: number = proj.data.data.id;
      const invite = await admin.post(`/projects/${proj.data.data._id}/invites`, {
        email: persona.email,
        role: 'manager',
      });
      expect(invite.status).toBe(201);

      await watchForNoAccess(page);
      await loginAsPersona(page, baseURL!, persona);

      // Never through /welcome: the claim must land before Home lists projects.
      await expectDashboard(page, projectId);
      expect(await sawNoAccess(page)).toBe(false);

      await clientSideNavigate(page, '/profile');
      const link = page.getByRole('link', { name: new RegExp(`^${projectName} \\(`) });
      await expect(link).toBeVisible({ timeout: 15_000 });
      await expect(link.locator('xpath=..')).toContainText('Manager');

      await clientSideNavigate(page, '/projects');
      await expect(page.getByRole('cell', { name: projectName, exact: true })).toBeVisible({ timeout: 15_000 });
    } finally {
      if (persona) await persona.cleanup();
    }
  });
});
