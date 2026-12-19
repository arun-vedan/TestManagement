const Job = require('../../models/job');
const Runner = require('../../models/runner');

const base = () => ({ id: 1, jobId: 'JOB-1', projectId: 7, spec: { spec: 'srckube/v1' }, requiredCapabilities: ['engine:playwright'] });

describe('Job model (EX-05)', () => {
  test('requires projectId', async () => {
    const { projectId, ...rest } = base();
    await expect(new Job(rest).validate()).rejects.toThrow('Project Id is mandatory');
  });

  test('defaults status queued and browser chromium', () => {
    const job = new Job(base());
    expect(job.status).toBe('queued');
    expect(job.browser).toBe('chromium');
    expect(job.cancelRequested).toBe(false);
  });

  test('rejects unknown status', async () => {
    await expect(new Job({ ...base(), status: 'paused' }).validate()).rejects.toThrow();
  });

  test('toJSON has no __v', () => {
    expect(new Job(base()).toJSON()).not.toHaveProperty('__v');
  });

  test('lists the finished states', () => {
    expect(Job.FINISHED).toEqual(['passed', 'failed', 'cancelled', 'error']);
  });

  test('runner schema indexes tokenHash', () => {
    expect(Runner.schema.indexes().some(([fields]) => fields.tokenHash === 1)).toBe(true);
  });
});
