// A running job whose runner has gone quiet is not left "running" forever:
// after STALE_MS with no report it becomes an error. Applied lazily, on every
// claim and every job read, so no background timer is needed.

const STALE_MS = 5 * 60 * 1000;
const STALE_MESSAGE = 'The runner stopped reporting';

async function expireStale(Job, filter, now = new Date()) {
  const stale = { ...filter, status: 'running', lastReportAt: { $lt: new Date(now.getTime() - STALE_MS) } };
  const expired = { status: 'error', error: { kind: 'error', message: STALE_MESSAGE }, finishedAt: now };
  // RS-01: a stored test's result is recorded even when its runner vanished.
  // A recording (RC-01) is not a test result: it records nothing.
  await Job.updateMany({ ...stale, testCaseId: { $exists: true }, kind: { $ne: 'record' } }, { ...expired, resultState: 'pending' });
  await Job.updateMany(stale, expired);
}

module.exports = { expireStale, STALE_MS, STALE_MESSAGE };
