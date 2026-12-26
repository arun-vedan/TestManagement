import axiosPrivate from './axios';
import { AutomationSpec, Step } from '../automation/spec';

// Automation authoring UI (Phase 1): the stored-test routes (automationService,
// AD-01/AD-11), elements (objectRepo, OR-01), jobs, runners and environment
// settings (orchestratorService) and the case's automated results
// (testPlanExecutionService, RS-02). Same convention as datasetApi.ts: its own
// module, axiosPrivate with full paths, X-Project-Id added by the interceptor.

export interface TestVersionSummary {
    testCaseId: string;
    version: number;
    testCaseVersion?: number;
    application: string;
    createdBy?: string;
    createdAt?: string;
}

export interface TestVersion extends TestVersionSummary {
    spec: AutomationSpec;
    elementRefs?: string[];
}

export interface Locator { strategy: string; value: string; name?: string }

export interface Element {
    elementId: string;
    application: string;
    page: string;
    name: string;
    locators: Locator[];
}

export interface JobError { kind?: string; message?: string }

export interface JobStep {
    index: number;
    keyword: string;
    summary?: string;
    status: 'passed' | 'failed';
    durationMs?: number;
    error?: JobError;
}

export type JobStatus = 'queued' | 'running' | 'passed' | 'failed' | 'cancelled' | 'error';
export const FINISHED_JOB_STATUSES: JobStatus[] = ['passed', 'failed', 'cancelled', 'error'];

export interface Job {
    jobId: string;
    /** PB-06: set on each job of a data-driven run. */
    batchId?: string;
    iterationIndex?: number;
    iterationValues?: Array<{ name: string; value: string }>;
    browser?: string;
    status: JobStatus;
    testCaseId?: string;
    automationVersion?: number;
    /** The spec the job runs, snapshotted when it was queued. */
    spec?: AutomationSpec;
    environmentName?: string;
    runnerId?: string | null;
    steps: JobStep[];
    error?: JobError;
    cancelRequested?: boolean;
    queuedAt?: string;
    startedAt?: string | null;
    finishedAt?: string | null;
}

/** RC-01: a record job. recordedLines grow while it records; recording is set once it passes. */
export interface RecordingJob extends Job {
    kind: 'record';
    targetRunnerId?: string;
    record?: { application: string; url: string; insertAfter: number; baseVersion: number };
    recordedLines?: string[];
    recording?: import('../automation/recordingSave').Recording;
    stopRequested?: boolean;
}

export interface StartRecordingBody {
    testCaseId: string;
    runnerId: string;
    application: string;
    environmentId?: string;
    url?: string;
    insertAfter?: number;
    data?: Array<{ name: string; value: string }>;
}

export interface Runner {
    runnerId: string;
    name: string;
    kind?: 'local' | 'self-hosted';
    /** EX-07 routing tags, such as browser:firefox. */
    capabilities?: string[];
    /** Who registered it (Keycloak sub). */
    createdBy?: string;
    status: 'registered' | 'online' | 'offline';
    lastSeenAt?: string | null;
}

/** An environment's run settings. Secret values never leave the server: names only. */
export interface RunEnvironmentSettings {
    environmentId: string;
    protected: boolean;
    confirmedUrl: string | null;
    variables: Array<{ name: string; value: string }>;
    secrets: Array<{ name: string }>;
}

export interface AutomationResultStep {
    index: number;
    keyword: string;
    summary?: string;
    status: string;
    durationMs?: number;
    errorMessage?: string;
}

export interface AutomationResult {
    runId: string;
    runName: string;
    source?: string;
    testCaseId: string;
    status: string;
    automationJobId: string;
    automationVersion?: number;
    environmentName?: string;
    runnerId?: string;
    browser?: string;
    startedAt?: string;
    finishedAt?: string;
    durationMs?: number;
    errorMessage?: string;
    automationSteps: AutomationResultStep[];
    /** PB-06: the dataset row this result ran with. */
    iterationIndex?: number;
    iterationValues?: Record<string, string>;
}

const testsBase = (testCaseId: string) => `/api/v1/automation/tests/${encodeURIComponent(testCaseId)}`;

export const listVersions = async (testCaseId: string): Promise<TestVersionSummary[]> =>
    (await axiosPrivate.get(`${testsBase(testCaseId)}/versions`)).data.data;

export const getVersion = async (testCaseId: string, version: number): Promise<TestVersion> =>
    (await axiosPrivate.get(`${testsBase(testCaseId)}/versions/${version}`)).data.data;

export const saveVersion = async (
    testCaseId: string,
    spec: AutomationSpec,
    baseVersion: number
): Promise<{ data: TestVersion; warnings: string[] }> => {
    const resp = await axiosPrivate.post(`${testsBase(testCaseId)}/versions`, { spec, baseVersion });
    return { data: resp.data.data, warnings: resp.data.warnings ?? [] };
};

export const listElements = async (application?: string): Promise<Element[]> =>
    (await axiosPrivate.get('/api/v1/objectrepo/elements', { params: application ? { application } : {} })).data.data;

export const createElement = async (body: { application: string; page: string; name: string; locators: Locator[] }): Promise<Element> =>
    (await axiosPrivate.post('/api/v1/objectrepo/elements', {
        application: body.application,
        page: body.page,
        name: body.name,
        locators: body.locators
    })).data.data;

export const updateElementLocators = async (elementId: string, locators: Locator[]): Promise<Element> =>
    (await axiosPrivate.put(`/api/v1/objectrepo/elements/${encodeURIComponent(elementId)}`, { locators })).data.data;

export const deleteElement = async (elementId: string): Promise<void> => {
    await axiosPrivate.delete(`/api/v1/objectrepo/elements/${encodeURIComponent(elementId)}`);
};

/** A test case whose latest version uses an element, with the steps that name it (OR-03). */
export interface ElementUsage {
    testCaseId: string;
    version: number;
    steps: Array<{ index: number; step: Step }>;
}

export const getElementUsage = async (application: string, element: string): Promise<ElementUsage[]> =>
    (await axiosPrivate.get('/api/v1/automation/tests/usage', { params: { application, element } })).data.data;

export const getUsageCounts = async (application: string): Promise<Array<{ element: string; tests: number }>> =>
    (await axiosPrivate.get('/api/v1/automation/tests/usage/counts', { params: { application } })).data.data;

/** AD-05: a step group, the automation of a shared step. */
export interface GroupSummary {
    sharedStepId: string;
    version: number;
    title?: string;
    application: string;
    params: string[];
}

export interface StepGroupDoc {
    spec: 'srckube/v1';
    group: string;
    application: string;
    params: string[];
    steps: Step[];
}

const groupsBase = '/api/v1/automation/tests/groups';

export const listGroups = async (): Promise<GroupSummary[]> => (await axiosPrivate.get(groupsBase)).data.data;

export const getGroup = async (sharedStepId: string): Promise<GroupSummary & { group: StepGroupDoc }> =>
    (await axiosPrivate.get(`${groupsBase}/${encodeURIComponent(sharedStepId)}`)).data.data;

export const saveGroupVersion = async (sharedStepId: string, group: StepGroupDoc, baseVersion: number): Promise<{ data: GroupSummary; warnings: string[] }> => {
    const resp = await axiosPrivate.post(`${groupsBase}/${encodeURIComponent(sharedStepId)}/versions`, { group, baseVersion });
    return { data: resp.data.data, warnings: resp.data.warnings ?? [] };
};

export const startRecording = async (body: StartRecordingBody): Promise<RecordingJob> => {
    const { testCaseId, runnerId, application, environmentId, url, insertAfter, data } = body;
    return (await axiosPrivate.post('/api/v1/recordings', {
        testCaseId,
        runnerId,
        application,
        ...(environmentId ? { environmentId } : {}),
        ...(url ? { url } : {}),
        ...(insertAfter !== undefined ? { insertAfter } : {}),
        ...(data && data.length > 0 ? { data } : {})
    })).data.data;
};

export const getRecording = async (jobId: string): Promise<RecordingJob> => (await axiosPrivate.get(`/api/v1/recordings/${encodeURIComponent(jobId)}`)).data.data;

export const stopRecording = async (jobId: string): Promise<RecordingJob> =>
    (await axiosPrivate.post(`/api/v1/recordings/${encodeURIComponent(jobId)}/stop`, {})).data.data;

export type Browser = 'chromium' | 'firefox' | 'webkit';

export interface RunOptions {
    testCaseId: string;
    version: number;
    environmentId?: string | null;
    /** PB-04. */
    browser?: Browser;
    headed?: boolean;
    viewport?: { width: number; height: number };
    locale?: string;
    /** PB-06: every row of the case's dataset, or some of them (0-based). */
    dataRows?: 'all' | number[];
    /** RS-01: record the result in this run instead of a new one. */
    testExecutionId?: string | null;
}

/** PB-04 / PB-06: queue a stored test with its run options; one job per data row when rows are asked for. */
export const queueRun = async (o: RunOptions): Promise<{ job: Job; batchId?: string; jobs: Job[] }> => {
    const body: Record<string, unknown> = { testCaseId: o.testCaseId, version: o.version };
    if (o.environmentId) body.environmentId = o.environmentId;
    if (o.browser && o.browser !== 'chromium') body.browser = o.browser;
    if (o.headed) body.headed = true;
    if (o.dataRows !== undefined) body.dataRows = o.dataRows;
    if (o.testExecutionId) body.testExecutionId = o.testExecutionId;
    if (o.viewport) body.viewport = o.viewport;
    if (o.locale) body.locale = o.locale;
    const resp = (await axiosPrivate.post('/api/v1/jobs', body)).data;
    return resp.batchId ? { job: resp.data, batchId: resp.batchId, jobs: resp.jobs } : { job: resp.data, jobs: [resp.data] };
};

export const listBatch = async (batchId: string): Promise<Job[]> => (await axiosPrivate.get('/api/v1/jobs', { params: { batchId } })).data.data;

export interface RunForCase { runId: string; runName: string; source?: string; createdAt?: string; iterations: number[] }

export const getRunsForCase = async (testCaseId: string): Promise<RunForCase[]> =>
    (await axiosPrivate.get('/api/v1/testexecution/runs-for-case', { params: { testCaseId } })).data.data;

export const queueJob = async (body: { testCaseId: string; version: number; environmentId?: string | null }): Promise<Job> => {
    const { environmentId, ...rest } = body;
    return (await axiosPrivate.post('/api/v1/jobs', environmentId ? { ...rest, environmentId } : rest)).data.data;
};

export const getJob = async (jobId: string): Promise<Job> => (await axiosPrivate.get(`/api/v1/jobs/${encodeURIComponent(jobId)}`)).data.data;

export const cancelJob = async (jobId: string): Promise<Job> =>
    (await axiosPrivate.post(`/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {})).data.data;

export const listRunners = async (): Promise<Runner[]> => (await axiosPrivate.get('/api/v1/runners')).data.data;

export const listRunEnvironments = async (): Promise<RunEnvironmentSettings[]> => (await axiosPrivate.get('/api/v1/run-environments')).data.data;

export const getAutomationResults = async (testCaseId: string): Promise<AutomationResult[]> =>
    (await axiosPrivate.get('/api/v1/testexecution/automation-results', { params: { testCaseId } })).data.data;

interface HttpishError { response?: { status?: number; data?: { error?: unknown; errors?: unknown } } }

/** The server's own message, never a stack. */
export function errorMessage(err: unknown): string {
    const msg = (err as HttpishError | undefined)?.response?.data?.error;
    return typeof msg === 'string' && msg ? msg : 'Something went wrong';
}

export function errorStatus(err: unknown): number | undefined {
    return (err as HttpishError | undefined)?.response?.status;
}

/** The service is not there at all (production before the orchestrator deploys). */
export function isUnavailable(err: unknown): boolean {
    const status = errorStatus(err);
    return status === undefined || status === 404 || status === 502 || status === 503;
}
