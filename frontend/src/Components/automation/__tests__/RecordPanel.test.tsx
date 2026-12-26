import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecordPanel, RecordPanelProps } from '../RecordPanel';
import * as api from '../../../api/automationApi';
import { getEnvironments } from '../../../api/releaseApi';
import { createDataset, getDataset, updateDataset } from '../../../api/datasetApi';

// RC-01/RC-04/RC-05: recording from the test case. The network is mocked.
jest.mock('../../../api/automationApi', () => ({
    ...jest.requireActual('../../../api/automationApi'),
    listRunners: jest.fn(),
    listElements: jest.fn(),
    startRecording: jest.fn(),
    getRecording: jest.fn(),
    stopRecording: jest.fn(),
    cancelJob: jest.fn(),
    createElement: jest.fn(),
    saveVersion: jest.fn()
}));
jest.mock('../../../api/releaseApi', () => ({ getEnvironments: jest.fn() }));
jest.mock('../../../keycloak', () => ({ __esModule: true, default: { tokenParsed: { sub: 'me' } } }));
jest.mock('../../../api/datasetApi', () => ({ getDataset: jest.fn(), updateDataset: jest.fn(), createDataset: jest.fn() }));

const m = api as jest.Mocked<typeof api>;
const STAGING = { _id: 'a'.repeat(24), id: 1, name: 'Staging', projectId: 1, url: 'https://staging.test' };
const now = () => new Date().toISOString();
const LATEST = {
    version: 3,
    spec: {
        spec: 'srckube/v1' as const,
        testCase: 'TC-12',
        application: 'shop',
        steps: [{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: '${data.email}' } }, { click: { element: 'Login.SignIn' } }]
    }
};

function renderPanel(props: Partial<RecordPanelProps> = {}) {
    const onSaved = jest.fn();
    const onClose = jest.fn();
    const onBindDataset = jest.fn().mockResolvedValue(undefined);
    const view = render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <RecordPanel open testCaseId="TC-12" latest={LATEST} datasetId="ds-1" onBindDataset={onBindDataset} onSaved={onSaved} onClose={onClose} pollMs={20} {...props} />
        </QueryClientProvider>
    );
    return { onSaved, onClose, onBindDataset, unmount: view.unmount };
}

const recordingJob = (over: Partial<api.RecordingJob> = {}): api.RecordingJob =>
    ({ jobId: 'JOB-5', kind: 'record', status: 'running', steps: [], spec: LATEST.spec, recordedLines: [], record: { application: 'shop', url: 'https://staging.test', insertAfter: 2, baseVersion: 3 }, ...over }) as api.RecordingJob;

const RECORDED = {
    spec: {
        ...LATEST.spec,
        steps: [LATEST.spec.steps[0], LATEST.spec.steps[1], { fill: { element: 'Login.Password', value: '${secret.loginPassword}' } }, { fill: { element: 'Login.Promo', value: '${data.promo}' } }, LATEST.spec.steps[2]]
    },
    newElements: [{ page: 'Login', name: 'Promo', locators: [{ strategy: 'label', value: 'Promo code' }] }],
    samples: [{ column: 'promo', value: 'XMAS' }],
    notes: ['not recorded yet: dialog'],
    fragile: []
};

beforeEach(() => {
    jest.clearAllMocks();
    m.listRunners.mockResolvedValue([
        { runnerId: 'RNR-1', name: "Asha's laptop", kind: 'local', createdBy: 'me', status: 'online', lastSeenAt: now() },
        { runnerId: 'RNR-2', name: 'Old box', kind: 'local', createdBy: 'me', status: 'offline', lastSeenAt: null },
        { runnerId: 'RNR-3', name: "Ben's laptop", kind: 'local', createdBy: 'ben', status: 'online', lastSeenAt: now() },
        { runnerId: 'RNR-4', name: 'CI pool', kind: 'self-hosted', createdBy: 'me', status: 'online', lastSeenAt: now() }
    ] as any);
    m.listElements.mockResolvedValue([]);
    (getEnvironments as jest.Mock).mockResolvedValue([STAGING]);
    (getDataset as jest.Mock).mockResolvedValue({ _id: 'ds-1', title: 'Logins', columns: ['email'], rows: [['ann@example.com'], ['bob@example.com']] });
    m.startRecording.mockResolvedValue(recordingJob({ status: 'queued' }));
    m.getRecording.mockResolvedValue(recordingJob());
});

async function startOnStaging(where?: string) {
    await screen.findByRole('option', { name: "Asha's laptop" });
    fireEvent.change(screen.getByLabelText('Record on'), { target: { value: 'RNR-1' } });
    fireEvent.change(screen.getByLabelText('Open on'), { target: { value: STAGING._id } });
    if (where !== undefined) fireEvent.change(screen.getByLabelText('Where'), { target: { value: where } });
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
}

describe('RecordPanel setup', () => {
    it('offers only online runners, and starts a recording on an environment after step 2 with the first data row', async () => {
        renderPanel();
        await screen.findByRole('option', { name: "Asha's laptop" });
        expect(screen.queryByRole('option', { name: 'Old box' })).not.toBeInTheDocument();
        // Review I3: only your own local agents; never a colleague's laptop or a pool runner.
        expect(screen.queryByRole('option', { name: "Ben's laptop" })).not.toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'CI pool' })).not.toBeInTheDocument();
        expect(screen.getByText('shop')).toBeInTheDocument();
        await startOnStaging('2');
        await waitFor(() => expect(m.startRecording).toHaveBeenCalled());
        expect(m.startRecording).toHaveBeenCalledWith({ testCaseId: 'TC-12', runnerId: 'RNR-1', application: 'shop', environmentId: STAGING._id, insertAfter: 2, data: [{ name: 'email', value: 'ann@example.com' }] });
    });

    it('records at the end by default, and can open a typed URL instead of an environment', async () => {
        renderPanel({ datasetId: null });
        await screen.findByRole('option', { name: "Asha's laptop" });
        fireEvent.change(screen.getByLabelText('Record on'), { target: { value: 'RNR-1' } });
        fireEvent.change(screen.getByLabelText('Open on'), { target: { value: 'url' } });
        fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://localhost:4100' } });
        fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
        await waitFor(() => expect(m.startRecording).toHaveBeenCalledWith({ testCaseId: 'TC-12', runnerId: 'RNR-1', application: 'shop', url: 'http://localhost:4100', insertAfter: 3, data: [] }));
    });

    it('a first recording asks for the application and has no Where', async () => {
        renderPanel({ latest: null, datasetId: null });
        await screen.findByRole('option', { name: "Asha's laptop" });
        expect(screen.queryByLabelText('Where')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Start recording' })).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Record on'), { target: { value: 'RNR-1' } });
        fireEvent.change(screen.getByLabelText('Open on'), { target: { value: STAGING._id } });
        expect(screen.getByRole('button', { name: 'Start recording' })).toBeDisabled();
        fireEvent.change(screen.getByRole('combobox', { name: 'Application' }), { target: { value: 'shop' } });
        expect(screen.getByRole('button', { name: 'Start recording' })).toBeEnabled();
    });

    it('says how to get a runner when none is online', async () => {
        m.listRunners.mockResolvedValue([{ runnerId: 'RNR-2', name: 'Old box', kind: 'local', createdBy: 'me', status: 'offline', lastSeenAt: null }] as any);
        renderPanel();
        expect(await screen.findByText(/None of your runners is online/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Start recording' })).toBeDisabled();
    });

    it("shows the server's refusal", async () => {
        m.startRecording.mockRejectedValue({ response: { status: 409, data: { error: "Asha's laptop is not online: start the srckube agent on it, then try again" } } });
        renderPanel();
        await startOnStaging();
        expect(await screen.findByText(/is not online: start the srckube agent/)).toBeInTheDocument();
    });
});

describe('RecordPanel while recording', () => {
    it('shows each recorded line live, and Stop and review asks the agent to finish', async () => {
        m.getRecording.mockResolvedValue(recordingJob({ recordedLines: ['1. Fill Login.Password with ${secret.loginPassword}', '2. Fill Login.Promo with "XMAS"'] }));
        m.stopRecording.mockResolvedValue(recordingJob({ stopRequested: true }));
        renderPanel();
        await startOnStaging();
        expect(await screen.findByText('2. Fill Login.Promo with "XMAS"')).toBeInTheDocument();
        expect(screen.getByText(/Recording on Asha's laptop/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Stop and review' }));
        await waitFor(() => expect(m.stopRecording).toHaveBeenCalledWith('JOB-5'));
    });

    it('Discard cancels the recording', async () => {
        m.cancelJob.mockResolvedValue({} as any);
        const { onClose } = renderPanel();
        await startOnStaging();
        fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
        await waitFor(() => expect(m.cancelJob).toHaveBeenCalledWith('JOB-5'));
        await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('a replay that failed is shown with its reason', async () => {
        m.getRecording.mockResolvedValue(recordingJob({ status: 'error', error: { kind: 'error', message: 'Step 2 could not be replayed: Could not find Login.Email within 10 s' } }));
        renderPanel();
        await startOnStaging('2');
        expect(await screen.findByText(/Step 2 could not be replayed/)).toBeInTheDocument();
    });
});

describe('RecordPanel review and save', () => {
    beforeEach(() => {
        m.getRecording.mockResolvedValue(recordingJob({ status: 'passed', recording: RECORDED as any }));
        m.createElement.mockImplementation(async (b) => ({ elementId: 'EL-9', ...b }) as any);
        (updateDataset as jest.Mock).mockResolvedValue({});
        m.saveVersion.mockResolvedValue({ data: { version: 4 } as any, warnings: [] });
    });

    it('shows the merged steps with the new ones marked, the new elements, data columns and secrets', async () => {
        renderPanel();
        await startOnStaging('2');
        const review = await screen.findByRole('region', { name: 'Review the recording' });
        const items = within(review).getAllByRole('listitem').map((li) => li.textContent);
        expect(items.slice(0, 5)).toEqual([
            'Open ${env.baseUrl}/login',
            'Fill Login.Email with "${data.email}"',
            'NewFill Login.Password with "${secret.loginPassword}"',
            'NewFill Login.Promo with "${data.promo}"',
            'Click Login.SignIn'
        ]);
        expect(items).toContain('Login.Promo');
        expect(within(review).getByText(/promo = XMAS/)).toBeInTheDocument();
        expect(within(review).getByText(/loginPassword/, { selector: 'strong' })).toBeInTheDocument();
        expect(within(review).getByText(/not recorded yet: dialog/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save as version 4' })).toBeEnabled();
    });

    it('saves: the element, the data column into every dataset row, then version 4 from version 3', async () => {
        const { onSaved } = renderPanel();
        await startOnStaging('2');
        fireEvent.click(await screen.findByRole('button', { name: 'Save as version 4' }));
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(4, []));
        expect(m.createElement).toHaveBeenCalledWith({ application: 'shop', page: 'Login', name: 'Promo', locators: [{ strategy: 'label', value: 'Promo code' }] });
        expect(updateDataset).toHaveBeenCalledWith('ds-1', { title: 'Logins', columns: ['email', 'promo'], rows: [['ann@example.com', 'XMAS'], ['bob@example.com', 'XMAS']] });
        expect(m.saveVersion).toHaveBeenCalledWith('TC-12', RECORDED.spec, 3);
    });

    it('with no dataset bound, creates one and binds it through the test case', async () => {
        (createDataset as jest.Mock).mockResolvedValue({ _id: 'ds-new' });
        const { onBindDataset } = renderPanel({ datasetId: null });
        await screen.findByRole('option', { name: "Asha's laptop" });
        fireEvent.change(screen.getByLabelText('Record on'), { target: { value: 'RNR-1' } });
        fireEvent.change(screen.getByLabelText('Open on'), { target: { value: STAGING._id } });
        fireEvent.change(screen.getByLabelText('Where'), { target: { value: '0' } });
        fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Save as version 4' }));
        await waitFor(() => expect(onBindDataset).toHaveBeenCalledWith('ds-new'));
        expect(createDataset).toHaveBeenCalledWith({ title: 'TC-12 data', columns: ['promo'], rows: [['XMAS']] });
    });

    it('stops polling once the recording has finished', async () => {
        renderPanel();
        await startOnStaging('2');
        await screen.findByRole('button', { name: 'Save as version 4' });
        const calls = m.getRecording.mock.calls.length;
        await act(async () => {
            await new Promise((r) => setTimeout(r, 120));
        });
        expect(m.getRecording.mock.calls.length).toBe(calls);
    });

    it('a retry after a failed save does not create the elements again (review I4)', async () => {
        m.saveVersion.mockRejectedValueOnce({ response: { status: 502, data: { error: 'Could not reach testRepoService' } } }).mockResolvedValueOnce({ data: { version: 4 } as any, warnings: [] });
        const { onSaved } = renderPanel();
        await startOnStaging('2');
        fireEvent.click(await screen.findByRole('button', { name: 'Save as version 4' }));
        expect(await screen.findByText('Could not reach testRepoService')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save as version 4' }));
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(4, []));
        expect(m.createElement).toHaveBeenCalledTimes(1);
        expect(updateDataset).toHaveBeenCalledTimes(1);
    });

    it('a version conflict ends with what was kept and no Save to retry (review I4)', async () => {
        m.saveVersion.mockRejectedValue({ response: { status: 409, data: { error: 'TC-12 was changed by someone else (now version 4); reload it' } } });
        renderPanel();
        await startOnStaging('2');
        fireEvent.click(await screen.findByRole('button', { name: 'Save as version 4' }));
        expect(await screen.findByText(/Someone saved TC-12 while you recorded/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Save as version 4' })).not.toBeInTheDocument();
    });

    it('saves the recording for this test case and application whatever the agent wrote in it (review #6)', async () => {
        m.getRecording.mockResolvedValue(recordingJob({ status: 'passed', recording: { ...RECORDED, spec: { ...RECORDED.spec, testCase: 'TC-99', application: 'other' } } as any }));
        renderPanel();
        await startOnStaging('2');
        fireEvent.click(await screen.findByRole('button', { name: 'Save as version 4' }));
        await waitFor(() => expect(m.saveVersion).toHaveBeenCalled());
        expect(m.saveVersion.mock.calls[0][1]).toMatchObject({ testCase: 'TC-12', application: 'shop' });
    });

    it('marks the new steps from the job\u2019s own starting spec, not the version on screen (review #5)', async () => {
        renderPanel({ latest: { version: 3, spec: { ...LATEST.spec, steps: LATEST.spec.steps.slice(0, 1) } } });
        await startOnStaging('1');
        const review = await screen.findByRole('region', { name: 'Review the recording' });
        expect(within(review).getAllByText('New')).toHaveLength(2);
    });
});

describe('RecordPanel leaving (review I2)', () => {
    it('leaving while recording discards it, so the runner is not left waiting', async () => {
        m.cancelJob.mockResolvedValue({} as any);
        const { unmount } = renderPanel();
        await startOnStaging();
        await screen.findByText(/Recording on/);
        unmount();
        await waitFor(() => expect(m.cancelJob).toHaveBeenCalledWith('JOB-5'));
    });

    it('leaving after it finished discards nothing', async () => {
        m.getRecording.mockResolvedValue(recordingJob({ status: 'passed', recording: RECORDED as any }));
        const { unmount } = renderPanel();
        await startOnStaging('2');
        await screen.findByRole('button', { name: 'Save as version 4' });
        unmount();
        expect(m.cancelJob).not.toHaveBeenCalled();
    });
});
