import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import theme from '../../../Theme/theme';
import { RunPanel, RunPanelProps } from '../RunPanel';
import { cancelJob, getJob, listRunEnvironments, listRunners, queueRun, getRunsForCase, Job } from '../../../api/automationApi';
import { getEnvironments } from '../../../api/releaseApi';
import { Step } from '../../../automation/spec';
import { setCurrentProjectId } from '../../../currentProject';

// PB-01 (light): run the saved test on an environment and watch each step.
jest.mock('../../../api/automationApi', () => ({
    ...jest.requireActual('../../../api/automationApi'),
    queueRun: jest.fn(),
    getRunsForCase: jest.fn(),
    getJob: jest.fn(),
    cancelJob: jest.fn(),
    listRunners: jest.fn(),
    listRunEnvironments: jest.fn()
}));
jest.mock('../../../api/releaseApi', () => ({ getEnvironments: jest.fn() }));

const mockQueue = queueRun as jest.Mock;
const mockGetJob = getJob as jest.Mock;
const mockCancel = cancelJob as jest.Mock;
const mockRunners = listRunners as jest.Mock;
const mockRunEnvs = listRunEnvironments as jest.Mock;
const mockEnvs = getEnvironments as jest.Mock;

const STAGING = 'a'.repeat(24);
const PROD = 'b'.repeat(24);
const steps: Step[] = [{ open: { url: '${env.baseUrl}' } }, { click: { element: 'Login.SignIn' } }, { expect: { element: 'Home.Banner', visible: true } }];
const job = (over: Partial<Job> = {}): Job => ({ jobId: 'JOB-7', status: 'queued', steps: [], ...over });

function renderPanel(props: Partial<RunPanelProps> = {}, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    const onEnvironmentChange = jest.fn();
    const onFinished = jest.fn();
    const utils = render(
        <QueryClientProvider client={client}>
            <ThemeProvider theme={theme}>
                <RunPanel
                    testCaseId="TC-12"
                    version={3}
                    steps={steps}
                    canRun
                    canRunProtected={false}
                    pollMs={20}
                    onEnvironmentChange={onEnvironmentChange}
                    onFinished={onFinished}
                    {...props}
                />
            </ThemeProvider>
        </QueryClientProvider>
    );
    return { onEnvironmentChange, onFinished, unmount: utils.unmount };
}

const stepRow = (n: number) => screen.getByRole('listitem', { name: `Step ${n}` });

beforeEach(() => {
    jest.clearAllMocks();
    mockEnvs.mockResolvedValue([
        { _id: STAGING, id: 1, name: 'Staging', projectId: 7, url: 'https://staging.test' },
        { _id: PROD, id: 2, name: 'Production', projectId: 7, url: 'https://prod.test' }
    ]);
    mockRunEnvs.mockResolvedValue([
        { environmentId: STAGING, protected: false, confirmedUrl: null, variables: [{ name: 'user', value: 'qa' }], secrets: [{ name: 'password' }] },
        { environmentId: PROD, protected: true, confirmedUrl: 'https://prod.test', variables: [], secrets: [] }
    ]);
    mockRunners.mockResolvedValue([{ runnerId: 'RUN-1', name: 'laptop', status: 'online', lastSeenAt: new Date().toISOString() }]);
    mockQueue.mockImplementation(async () => ({ job: job(), jobs: [job()] }));
    (getRunsForCase as jest.Mock).mockResolvedValue([]);
});

describe('RunPanel', () => {
    it('disables a protected environment for someone who cannot run against it, and says why', async () => {
        renderPanel();
        fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Environment' }));
        const prod = await screen.findByRole('option', { name: /Production/ });
        expect(prod).toHaveAttribute('aria-disabled', 'true');
        expect(within(prod).getByText('Protected: needs a manager')).toBeInTheDocument();
        expect(screen.getByRole('option', { name: /Staging/ })).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('offers a protected environment to someone who can run against it', async () => {
        renderPanel({ canRunProtected: true });
        fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Environment' }));
        expect(await screen.findByRole('option', { name: /Production/ })).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('passes the chosen environment\'s names to lint, never values', async () => {
        const { onEnvironmentChange } = renderPanel();
        fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Environment' }));
        fireEvent.click(await screen.findByRole('option', { name: /Staging/ }));
        expect(onEnvironmentChange).toHaveBeenLastCalledWith({ name: 'Staging', url: 'https://staging.test', variables: ['user'], secrets: ['password'] });
    });

    it('queues the version on the environment and shows each step as it runs, then stops polling', async () => {
        const { onFinished } = renderPanel();
        fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Environment' }));
        fireEvent.click(await screen.findByRole('option', { name: /Staging/ }));

        const passed0 = { index: 0, keyword: 'open', status: 'passed' as const, durationMs: 120 };
        const failed1 = { index: 1, keyword: 'click', status: 'failed' as const, durationMs: 30, error: { kind: 'element', message: 'Login.SignIn was not found' } };
        mockGetJob
            .mockResolvedValueOnce(job({ status: 'running', steps: [passed0] }))
            .mockResolvedValueOnce(job({ status: 'running', steps: [passed0] }))
            .mockResolvedValue(job({ status: 'failed', steps: [passed0, failed1], error: { kind: 'element', message: 'Login.SignIn was not found' } }));

        fireEvent.click(screen.getByRole('button', { name: 'Run' }));
        await waitFor(() => expect(mockQueue).toHaveBeenCalledWith(expect.objectContaining({ testCaseId: 'TC-12', version: 3, environmentId: STAGING, browser: 'chromium' })));

        await waitFor(() => expect(within(stepRow(2)).getByText('running')).toBeInTheDocument());
        expect(within(stepRow(1)).getByText('passed')).toBeInTheDocument();
        expect(within(stepRow(3)).getByText('waiting')).toBeInTheDocument();

        await waitFor(() => expect(within(stepRow(2)).getByText('failed')).toBeInTheDocument());
        expect(within(stepRow(2)).getAllByText('Login.SignIn was not found').length).toBeGreaterThan(0);
        expect(within(stepRow(3)).getByText('not run')).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('JOB-7 failed');
        await waitFor(() => expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'JOB-7', status: 'failed' })));

        const calls = mockGetJob.mock.calls.length;
        await new Promise((r) => setTimeout(r, 150));
        expect(mockGetJob.mock.calls.length).toBe(calls);
    });

    it('queues with no environment when none is chosen', async () => {
        mockGetJob.mockResolvedValue(job({ status: 'passed', steps: [] }));
        renderPanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
        await waitFor(() => expect(mockQueue).toHaveBeenCalledWith(expect.objectContaining({ testCaseId: 'TC-12', version: 3, environmentId: null })));
    });

    it('cancels a running job', async () => {
        mockGetJob.mockResolvedValue(job({ status: 'running', steps: [] }));
        mockCancel.mockResolvedValue(job({ status: 'running', cancelRequested: true }));
        renderPanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Cancel run' }));
        await waitFor(() => expect(mockCancel).toHaveBeenCalledWith('JOB-7'));
    });

    it('shows the job\'s own error when it ends in error, and stops', async () => {
        mockGetJob.mockResolvedValue(job({ status: 'error', steps: [], error: { kind: 'stale', message: 'The runner stopped reporting' } }));
        const { onFinished } = renderPanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
        expect(await screen.findByText('The runner stopped reporting')).toBeInTheDocument();
        await waitFor(() => expect(onFinished).toHaveBeenCalled());
        expect(screen.queryByRole('button', { name: 'Cancel run' })).not.toBeInTheDocument();
    });

    it('shows the server\'s refusal when queueing fails', async () => {
        mockQueue.mockRejectedValueOnce({ response: { status: 403, data: { error: 'Production is protected: running against it needs run_protected_environments' } } });
        renderPanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
        expect(await screen.findByText('Production is protected: running against it needs run_protected_environments')).toBeInTheDocument();
    });

    it('says runs are not available, and hides Run, when the orchestrator is absent', async () => {
        mockRunners.mockRejectedValue({ response: { status: 503 } });
        renderPanel();
        expect(await screen.findByText('Automated runs aren\'t available on this server yet')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument();
    });

    it('warns when no runner is online but still lets the job queue', async () => {
        mockRunners.mockResolvedValue([{ runnerId: 'RUN-1', name: 'old', status: 'online', lastSeenAt: '2020-01-01T00:00:00Z' }]);
        renderPanel();
        expect(await screen.findByText('No runner is online: start the srckube agent on a machine that can reach the app')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Run' })).toBeEnabled();
    });

    it('has no Run button for someone who cannot run', async () => {
        renderPanel({ canRun: false });
        await waitFor(() => expect(mockRunners).toHaveBeenCalled());
        expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument();
    });

    it('never shows one project\'s environments or runners in another (review I2)', async () => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        setCurrentProjectId(1);
        const first = renderPanel({}, client);
        await waitFor(() => expect(mockRunners).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(mockEnvs).toHaveBeenCalledTimes(1));
        first.unmount();
        setCurrentProjectId(2);
        renderPanel({}, client);
        await waitFor(() => expect(mockRunners).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(mockEnvs).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(mockRunEnvs).toHaveBeenCalledTimes(2));
        setCurrentProjectId(1);
    });

    it('labels a job\'s steps from the spec the job runs, not the version on screen (review I3)', async () => {
        mockGetJob.mockResolvedValue(
            job({ status: 'running', automationVersion: 2, spec: { spec: 'srckube/v1', testCase: 'TC-12', application: 'shop', steps: [{ open: { url: 'https://old.test' } }] }, steps: [] })
        );
        renderPanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
        expect(await screen.findByText('1. Open https://old.test')).toBeInTheDocument();
        expect(screen.queryByText(/Click Login.SignIn/)).not.toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('JOB-7 running · version 2');
    });
});
