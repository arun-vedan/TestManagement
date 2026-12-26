// The automation-result consumer's write paths (review I3), against a small
// in-memory stand-in for the TestExecution model: concurrent first iterations
// of a batch, redelivery, a version conflict, named runs.

const { createAutomationResultHandler } = require('../../consumers/automationResult');
const { PermanentResultError } = require('../../lib/automationResult');

jest.mock('@srckube/service-core', () => ({ ...jest.requireActual('@srckube/service-core'), createLogger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }) }));

/** Documents with TestCases rows that support set(); save() can be told to fail once with a VersionError. */
function fakeModel({ versionErrorOnce = false } = {}) {
  const docs = [];
  let failNext = versionErrorOnce;
  const tick = () => new Promise((r) => setImmediate(r));
  const wrap = (raw) => {
    const doc = JSON.parse(JSON.stringify(raw));
    doc.TestCases = (doc.TestCases || []).map((row) => ({ ...row, set(fields) { for (const [k, v] of Object.entries(fields)) { if (v === undefined) delete this[k]; else this[k] = v; } } }));
    doc.save = async () => {
      await tick();
      if (failNext) {
        failNext = false;
        const err = new Error('No matching document found');
        err.name = 'VersionError';
        throw err;
      }
      const i = docs.findIndex((d) => d._id === doc._id);
      docs[i] = JSON.parse(JSON.stringify({ ...doc, save: undefined }));
    };
    return doc;
  };
  const matches = (d, f) => Object.entries(f).every(([k, v]) => d[k] === v);
  return {
    docs,
    async findOne(filter) {
      await tick();
      const d = docs.find((x) => matches(x, filter));
      return d ? wrap(d) : null;
    },
    async create(raw) {
      await tick();
      if (raw.automationBatchId && docs.some((d) => d.projectId === raw.projectId && d.automationBatchId === raw.automationBatchId)) {
        throw Object.assign(new Error('E11000'), { code: 11000, keyPattern: { projectId: 1, automationBatchId: 1 } });
      }
      if (raw.automationJobId && docs.some((d) => d.projectId === raw.projectId && d.automationJobId === raw.automationJobId)) {
        throw Object.assign(new Error('E11000'), { code: 11000, keyPattern: { projectId: 1, automationJobId: 1 } });
      }
      const doc = { _id: `run${docs.length + 1}`, TestExecutionId: `Run-${docs.length + 1}`, ...JSON.parse(JSON.stringify(raw)) };
      docs.push(doc);
      return doc;
    }
  };
}

const iteration = (i, over = {}) => ({
  jobId: `JOB-${i + 1}`,
  projectId: 7,
  testCaseId: 'TC-1',
  status: 'passed',
  finishedAt: `2026-12-26T10:00:0${i}Z`,
  batchId: 'BAT-1',
  iterationIndex: i,
  iterationValues: [{ name: 'email', value: `u${i}@x` }],
  steps: [],
  ...over
});

describe('automation-result consumer (PB-06)', () => {
  test('two first iterations of a batch arriving together make one run with both rows', async () => {
    const model = fakeModel();
    const handle = createAutomationResultHandler({ TestExecution: model });
    await Promise.all([handle(iteration(0)), handle(iteration(1))]);
    expect(model.docs).toHaveLength(1);
    expect(model.docs[0].TestCases.map((r) => r.iterationIndex).sort()).toEqual([0, 1]);
    expect(model.docs[0].automationBatchId).toBe('BAT-1');
  });

  test('a redelivered iteration is skipped and adds no row', async () => {
    const model = fakeModel();
    const handle = createAutomationResultHandler({ TestExecution: model });
    await handle(iteration(0));
    await handle(iteration(1));
    expect(await handle(iteration(1))).toBe('skipped');
    expect(model.docs[0].TestCases).toHaveLength(2);
  });

  test('a version conflict on save is retried', async () => {
    const model = fakeModel({ versionErrorOnce: true });
    const handle = createAutomationResultHandler({ TestExecution: model });
    await handle(iteration(0));
    expect(await handle(iteration(1))).toBe('added');
    expect(model.docs[0].TestCases).toHaveLength(2);
  });

  test('a named run gets the missing iteration row; one without the case is a permanent failure', async () => {
    const model = fakeModel();
    model.docs.push({ _id: 'a'.repeat(24), projectId: 7, TestExecutionId: 'Run-41', TestCases: [{ TestCaseId: 'TC-1', iterationIndex: 0 }] });
    model.docs.push({ _id: 'b'.repeat(24), projectId: 7, TestExecutionId: 'Run-42', TestCases: [{ TestCaseId: 'TC-9', iterationIndex: 0 }] });
    const handle = createAutomationResultHandler({ TestExecution: model });
    expect(await handle(iteration(2, { testExecutionId: 'a'.repeat(24) }))).toBe('added');
    expect(model.docs[0].TestCases.map((r) => r.iterationIndex)).toEqual([0, 2]);
    await expect(handle(iteration(1, { testExecutionId: 'b'.repeat(24) }))).rejects.toBeInstanceOf(PermanentResultError);
  });

  test('a single job still makes a run of its own, once', async () => {
    const model = fakeModel();
    const handle = createAutomationResultHandler({ TestExecution: model });
    const single = { jobId: 'JOB-9', projectId: 7, testCaseId: 'TC-1', status: 'failed', finishedAt: '2026-12-26T10:00:00Z', steps: [] };
    expect(await handle(single)).toBe('created');
    expect(await handle(single)).toBe('skipped');
    expect(model.docs).toHaveLength(1);
    expect(model.docs[0].TestCases[0].iterationIndex).toBe(0);
  });

  test('a duplicate key on another index is not mistaken for the batch run racing', async () => {
    const model = fakeModel();
    model.create = async () => {
      throw Object.assign(new Error('E11000'), { code: 11000, keyPattern: { projectId: 1, TestExecutionId: 1 } });
    };
    const handle = createAutomationResultHandler({ TestExecution: model });
    await expect(handle(iteration(0))).rejects.toThrow('E11000');
  });
});
