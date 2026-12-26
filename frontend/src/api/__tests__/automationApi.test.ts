// Automation authoring UI -- the client for the stored-test, object-repository,
// orchestrator and results routes. Mocks axiosPrivate, as datasetApi.test.ts does.
import axiosPrivate from '../axios';
import {
    listVersions,
    getVersion,
    saveVersion,
    listElements,
    queueJob,
    getJob,
    cancelJob,
    listRunners,
    listRunEnvironments,
    getAutomationResults,
    errorMessage,
    isUnavailable,
    createElement,
    updateElementLocators,
    deleteElement,
    getElementUsage,
    getUsageCounts,
    startRecording,
    getRecording,
    stopRecording,
    listGroups,
    getGroup,
    saveGroupVersion,
    queueRun,
    listBatch,
    getRunsForCase
} from '../automationApi';

jest.mock('../axios', () => ({
    __esModule: true,
    default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() }
}));

const mockGet = axiosPrivate.get as jest.Mock;
const mockPost = axiosPrivate.post as jest.Mock;
const mockPut = axiosPrivate.put as jest.Mock;
const mockDelete = axiosPrivate.delete as jest.Mock;

beforeEach(() => jest.clearAllMocks());

const spec = { spec: 'srckube/v1' as const, testCase: 'TC-12', application: 'shop', steps: [{ click: { element: 'Login.SignIn' } }] };

describe('api/automationApi.ts', () => {
    it('listVersions GETs the versions of a test case', async () => {
        mockGet.mockResolvedValueOnce({ data: { data: [{ version: 2 }, { version: 1 }] } });
        expect(await listVersions('TC-12')).toEqual([{ version: 2 }, { version: 1 }]);
        expect(mockGet).toHaveBeenCalledWith('/api/v1/automation/tests/TC-12/versions');
    });

    it('getVersion GETs one version with its spec', async () => {
        mockGet.mockResolvedValueOnce({ data: { data: { version: 1, spec } } });
        expect(await getVersion('TC-12', 1)).toEqual({ version: 1, spec });
        expect(mockGet).toHaveBeenCalledWith('/api/v1/automation/tests/TC-12/versions/1');
    });

    it('saveVersion POSTs the spec and the base version, and returns data and warnings', async () => {
        mockPost.mockResolvedValueOnce({ data: { data: { version: 3 }, warnings: ['w'] } });
        expect(await saveVersion('TC-12', spec, 2)).toEqual({ data: { version: 3 }, warnings: ['w'] });
        expect(mockPost).toHaveBeenCalledWith('/api/v1/automation/tests/TC-12/versions', { spec, baseVersion: 2 });
    });

    it('saveVersion gives an empty warning list when the server sends none', async () => {
        mockPost.mockResolvedValueOnce({ data: { data: { version: 1 } } });
        expect((await saveVersion('TC-12', spec, 0)).warnings).toEqual([]);
    });

    it('listElements GETs the elements, filtered by application when given', async () => {
        mockGet.mockResolvedValue({ data: { data: [{ page: 'Login', name: 'Email' }] } });
        expect(await listElements('shop')).toEqual([{ page: 'Login', name: 'Email' }]);
        expect(mockGet).toHaveBeenCalledWith('/api/v1/objectrepo/elements', { params: { application: 'shop' } });
        await listElements();
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/objectrepo/elements', { params: {} });
    });

    it('queueJob POSTs a stored test, with the environment only when one is chosen', async () => {
        mockPost.mockResolvedValue({ data: { data: { jobId: 'JOB-1' } } });
        expect(await queueJob({ testCaseId: 'TC-12', version: 2, environmentId: 'a'.repeat(24) })).toEqual({ jobId: 'JOB-1' });
        expect(mockPost).toHaveBeenCalledWith('/api/v1/jobs', { testCaseId: 'TC-12', version: 2, environmentId: 'a'.repeat(24) });
        await queueJob({ testCaseId: 'TC-12', version: 2, environmentId: null });
        expect(mockPost).toHaveBeenLastCalledWith('/api/v1/jobs', { testCaseId: 'TC-12', version: 2 });
    });

    it('getJob and cancelJob address the job', async () => {
        mockGet.mockResolvedValueOnce({ data: { data: { jobId: 'JOB-1', status: 'running' } } });
        expect(await getJob('JOB-1')).toEqual({ jobId: 'JOB-1', status: 'running' });
        expect(mockGet).toHaveBeenCalledWith('/api/v1/jobs/JOB-1');
        mockPost.mockResolvedValueOnce({ data: { data: { jobId: 'JOB-1', cancelRequested: true } } });
        expect(await cancelJob('JOB-1')).toEqual({ jobId: 'JOB-1', cancelRequested: true });
        expect(mockPost).toHaveBeenCalledWith('/api/v1/jobs/JOB-1/cancel', {});
    });

    it('listRunners, listRunEnvironments and getAutomationResults GET their routes', async () => {
        mockGet.mockResolvedValue({ data: { data: [] } });
        await listRunners();
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/runners');
        await listRunEnvironments();
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/run-environments');
        await getAutomationResults('TC-12');
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/testexecution/automation-results', { params: { testCaseId: 'TC-12' } });
    });

    it('createElement POSTs application, page, name and locators only', async () => {
        mockPost.mockResolvedValueOnce({ data: { data: { elementId: 'EL-1' } } });
        const locators = [{ strategy: 'testId', value: 'go' }];
        expect(await createElement({ application: 'shop', page: 'Cart', name: 'Go', locators })).toEqual({ elementId: 'EL-1' });
        expect(mockPost).toHaveBeenCalledWith('/api/v1/objectrepo/elements', { application: 'shop', page: 'Cart', name: 'Go', locators });
    });

    it('updateElementLocators PUTs the locators; deleteElement DELETEs', async () => {
        const locators = [{ strategy: 'css', value: '#go' }];
        mockPut.mockResolvedValueOnce({ data: { data: { elementId: 'EL-1', locators } } });
        expect(await updateElementLocators('EL-1', locators)).toEqual({ elementId: 'EL-1', locators });
        expect(mockPut).toHaveBeenCalledWith('/api/v1/objectrepo/elements/EL-1', { locators });
        mockDelete.mockResolvedValueOnce({ data: { data: {} } });
        await deleteElement('EL-1');
        expect(mockDelete).toHaveBeenCalledWith('/api/v1/objectrepo/elements/EL-1');
    });

    it('getElementUsage and getUsageCounts GET the where-used routes', async () => {
        mockGet.mockResolvedValue({ data: { data: [] } });
        await getElementUsage('shop', 'Login.SignIn');
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/automation/tests/usage', { params: { application: 'shop', element: 'Login.SignIn' } });
        await getUsageCounts('shop');
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/automation/tests/usage/counts', { params: { application: 'shop' } });
    });

    it('startRecording POSTs only the fields the server takes; getRecording and stopRecording address the job', async () => {
        mockPost.mockResolvedValueOnce({ data: { data: { jobId: 'JOB-3', kind: 'record' } } });
        expect(await startRecording({ testCaseId: 'TC-12', runnerId: 'RNR-1', application: 'shop', environmentId: 'e'.repeat(24), insertAfter: 2, data: [{ name: 'email', value: 'a' }] })).toEqual({ jobId: 'JOB-3', kind: 'record' });
        expect(mockPost).toHaveBeenCalledWith('/api/v1/recordings', { testCaseId: 'TC-12', runnerId: 'RNR-1', application: 'shop', environmentId: 'e'.repeat(24), insertAfter: 2, data: [{ name: 'email', value: 'a' }] });
        mockPost.mockResolvedValueOnce({ data: { data: { jobId: 'JOB-4' } } });
        await startRecording({ testCaseId: 'TC-12', runnerId: 'RNR-1', application: 'shop', url: 'https://x.test' });
        expect(mockPost).toHaveBeenLastCalledWith('/api/v1/recordings', { testCaseId: 'TC-12', runnerId: 'RNR-1', application: 'shop', url: 'https://x.test' });
        mockGet.mockResolvedValueOnce({ data: { data: { jobId: 'JOB-3', recordedLines: [] } } });
        expect(await getRecording('JOB-3')).toEqual({ jobId: 'JOB-3', recordedLines: [] });
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/recordings/JOB-3');
        mockPost.mockResolvedValueOnce({ data: { data: { jobId: 'JOB-3' } } });
        await stopRecording('JOB-3');
        expect(mockPost).toHaveBeenLastCalledWith('/api/v1/recordings/JOB-3/stop', {});
    });

    it('step group calls address /api/v1/automation/tests/groups (AD-05)', async () => {
        mockGet.mockResolvedValue({ data: { data: [] } });
        await listGroups();
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/automation/tests/groups');
        await getGroup('SS-4');
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/automation/tests/groups/SS-4');
        mockPost.mockResolvedValueOnce({ data: { data: { version: 1 }, warnings: ['w'] } });
        const group = { spec: 'srckube/v1' as const, group: 'SS-4', application: 'shop', params: [], steps: [{ click: { element: 'A.B' } }] };
        expect(await saveGroupVersion('SS-4', group, 0)).toEqual({ data: { version: 1 }, warnings: ['w'] });
        expect(mockPost).toHaveBeenLastCalledWith('/api/v1/automation/tests/groups/SS-4/versions', { group, baseVersion: 0 });
    });

    it('queueRun sends the run options and returns the batch when rows were asked for (PB-04, PB-06)', async () => {
        mockPost.mockResolvedValueOnce({ data: { data: { jobId: 'JOB-1' }, batchId: 'BAT-1', jobs: [{ jobId: 'JOB-1' }, { jobId: 'JOB-2' }] } });
        const out = await queueRun({ testCaseId: 'TC-12', version: 2, environmentId: null, browser: 'firefox', headed: true, dataRows: 'all', testExecutionId: 'r'.repeat(24), viewport: { width: 1280, height: 720 }, locale: 'en-GB' });
        expect(out).toEqual({ job: { jobId: 'JOB-1' }, batchId: 'BAT-1', jobs: [{ jobId: 'JOB-1' }, { jobId: 'JOB-2' }] });
        expect(mockPost).toHaveBeenLastCalledWith('/api/v1/jobs', { testCaseId: 'TC-12', version: 2, browser: 'firefox', headed: true, dataRows: 'all', testExecutionId: 'r'.repeat(24), viewport: { width: 1280, height: 720 }, locale: 'en-GB' });
        mockPost.mockResolvedValueOnce({ data: { data: { jobId: 'JOB-3' } } });
        expect(await queueRun({ testCaseId: 'TC-12', version: 2, environmentId: null })).toEqual({ job: { jobId: 'JOB-3' }, jobs: [{ jobId: 'JOB-3' }] });
        expect(mockPost).toHaveBeenLastCalledWith('/api/v1/jobs', { testCaseId: 'TC-12', version: 2 });
    });

    it('listBatch and getRunsForCase GET their routes', async () => {
        mockGet.mockResolvedValue({ data: { data: [] } });
        await listBatch('BAT-1');
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/jobs', { params: { batchId: 'BAT-1' } });
        await getRunsForCase('TC-12');
        expect(mockGet).toHaveBeenLastCalledWith('/api/v1/testexecution/runs-for-case', { params: { testCaseId: 'TC-12' } });
    });

    it('errorMessage gives the server error, or a plain fallback', () => {
        expect(errorMessage({ response: { status: 409, data: { error: 'TC-12 was changed by someone else' } } })).toBe('TC-12 was changed by someone else');
        expect(errorMessage(new Error('Network Error'))).toBe('Something went wrong');
        expect(errorMessage(undefined)).toBe('Something went wrong');
    });

    it('isUnavailable is true for no response, 404, 502 and 503 only', () => {
        expect(isUnavailable(new Error('Network Error'))).toBe(true);
        for (const status of [404, 502, 503]) expect(isUnavailable({ response: { status } })).toBe(true);
        for (const status of [400, 401, 403, 500]) expect(isUnavailable({ response: { status } })).toBe(false);
    });
});
