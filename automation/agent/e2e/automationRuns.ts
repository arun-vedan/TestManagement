// RS-01: a finished stored-test job records its result in a testPlanExecutionService
// run (source 'automation'), delivered through the orchestrator's outbox and
// the automation-result stream. The e2e scripts use this to prove the result
// arrived, and then to remove the runs they caused.
import type { AxiosInstance } from 'axios';

export interface AutomationRun {
  _id: string;
  automationJobId: string;
  TestCases: Array<{ TestCaseId: string; TestStatus: string; automationSteps?: unknown[] }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The run each job made, for jobs that have a result to record; waits up to timeoutMs for delivery. */
export async function automationRuns(api: AxiosInstance, jobIds: string[], timeoutMs = 30000): Promise<{ runs: AutomationRun[]; missing: string[] }> {
  const runs: AutomationRun[] = [];
  const missing: string[] = [];
  const deadline = Date.now() + timeoutMs;
  for (const jobId of jobIds) {
    const job = (await api.get(`/api/v1/jobs/${jobId}`)).data.data;
    if (!job || !job.resultState) continue;
    let found: AutomationRun | undefined;
    do {
      const list = await api.get(`/api/v1/testexecution`, { params: { automationJobId: jobId } });
      found = (list.data.data || [])[0];
      if (!found) await sleep(300);
    } while (!found && Date.now() < deadline);
    if (found) runs.push(found);
    else missing.push(jobId);
  }
  return { runs, missing };
}
