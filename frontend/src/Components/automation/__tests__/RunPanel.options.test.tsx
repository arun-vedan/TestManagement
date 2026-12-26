import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import theme from '../../../Theme/theme';
import { RunPanel, RunPanelProps } from '../RunPanel';
import { getRunsForCase, listBatch, listRunEnvironments, listRunners, queueRun, Job } from '../../../api/automationApi';
import { getEnvironments } from '../../../api/releaseApi';

// PB-04 / PB-06: Run lets you pick the browser, headed or not, the data rows
// and the run the results go into; a data-driven run shows each iteration.
jest.mock('../../../api/automationApi', () => ({
    ...jest.requireActual('../../../api/automationApi'),
    queueRun: jest.fn(),
    listBatch: jest.fn(),
    getJob: jest.fn(),
    cancelJob: jest.fn(),
    listRunners: jest.fn(),
    listRunEnvironments: jest.fn(),
    getRunsForCase: jest.fn()
}));
jest.mock('../../../api/releaseApi', () => ({ getEnvironments: jest.fn() }));

const DATASET = { columns: ['email'], rows: [['ann@example.com'], ['bob@example.com']] };
const steps = [{ open: { url: '${env.baseUrl}' } }, { fill: { element: 'Login.Email', value: '${data.email}' } }];
const it2 = (i: number, over: Partial<Job> = {}): Job =>
    ({ jobId: `JOB-${i + 1}`, batchId: 'BAT-1', iterationIndex: i, iterationValues: [{ name: 'email', value: DATASET.rows[i][0] }], status: 'queued', steps: [], spec: { spec: 'srckube/v1', testCase: 'TC-12', application: 'shop', steps }, ...over }) as Job;

function renderPanel(props: Partial<RunPanelProps> = {}) {
    const onFinished = jest.fn();
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ThemeProvider theme={theme}>
                <RunPanel testCaseId="TC-12" version={3} steps={steps as any} canRun canRunProtected={false} pollMs={20} onEnvironmentChange={jest.fn()} onFinished={onFinished} dataset={DATASET} {...props} />
            </ThemeProvider>
        </QueryClientProvider>
    );
    return { onFinished };
}

async function pick(label: RegExp, option: RegExp | string) {
    fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
    fireEvent.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
    jest.clearAllMocks();
    (getEnvironments as jest.Mock).mockResolvedValue([]);
    (listRunEnvironments as jest.Mock).mockResolvedValue([]);
    (listRunners as jest.Mock).mockResolvedValue([{ runnerId: 'RNR-1', name: 'pool', status: 'online', lastSeenAt: new Date().toISOString(), capabilities: ['engine:playwright', 'browser:chromium', 'browser:firefox'] }]);
    (getRunsForCase as jest.Mock).mockResolvedValue([{ runId: 'r'.repeat(24), runName: 'Run-41', source: 'ui', iterations: [0] }]);
});

describe('RunPanel run options', () => {
    it('runs every data row by default, on the chosen browser, headed, into a chosen run', async () => {
        (queueRun as jest.Mock).mockResolvedValue({ job: it2(0), batchId: 'BAT-1', jobs: [it2(0), it2(1)] });
        (listBatch as jest.Mock).mockResolvedValue([it2(0, { status: 'passed' }), it2(1, { status: 'failed', error: { kind: 'assertion', message: 'nope' } })]);
        const { onFinished } = renderPanel();
        expect(screen.getByRole('combobox', { name: /Data/ })).toHaveTextContent('All 2 rows');
        expect(screen.getByRole('combobox', { name: /Record results in/ })).toHaveTextContent('A new run');
        await pick(/Browser/, 'Firefox');
        fireEvent.click(screen.getByRole('checkbox', { name: 'Show the browser' }));
        await pick(/Record results in/, /Run-41/);
        fireEvent.click(screen.getByRole('button', { name: 'Run' }));
        await waitFor(() => expect(queueRun).toHaveBeenCalled());
        expect(queueRun).toHaveBeenCalledWith({ testCaseId: 'TC-12', version: 3, environmentId: null, browser: 'firefox', headed: true, dataRows: 'all', testExecutionId: 'r'.repeat(24) });
        const list = await screen.findByRole('list', { name: 'Iterations' });
        await waitFor(() => expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringMatching(/passed.*Iteration 0.*email = ann@example.com/), expect.stringMatching(/failed.*Iteration 1.*email = bob@example.com.*nope/)]));
        await waitFor(() => expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'JOB-2' })));
        expect(screen.getByText(/1 of 2 passed/)).toBeInTheDocument();
    });

    it('runs one chosen row, or no data at all', async () => {
        (queueRun as jest.Mock).mockResolvedValue({ job: it2(1), batchId: 'BAT-2', jobs: [it2(1)] });
        (listBatch as jest.Mock).mockResolvedValue([it2(1, { status: 'passed' })]);
        renderPanel();
        await pick(/Data/, /Row 1: email = bob@example.com/);
        fireEvent.click(screen.getByRole('button', { name: 'Run' }));
        await waitFor(() => expect(queueRun).toHaveBeenCalledWith(expect.objectContaining({ dataRows: [1] })));
    });

    it('a case with no dataset sends no rows, and More options sets the viewport and locale', async () => {
        (queueRun as jest.Mock).mockResolvedValue({ job: { jobId: 'JOB-9', status: 'queued', steps: [] }, jobs: [{ jobId: 'JOB-9', status: 'queued', steps: [] }] });
        renderPanel({ dataset: null });
        expect(screen.queryByRole('combobox', { name: /Data/ })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'More options' }));
        await pick(/Viewport/, /1920 × 1080/);
        fireEvent.change(screen.getByRole('textbox', { name: 'Locale' }), { target: { value: 'de-DE' } });
        fireEvent.click(screen.getByRole('button', { name: 'Run' }));
        await waitFor(() => expect(queueRun).toHaveBeenCalled());
        const sent = (queueRun as jest.Mock).mock.calls[0][0];
        expect(sent.dataRows).toBeUndefined();
        expect(sent).toMatchObject({ viewport: { width: 1920, height: 1080 }, locale: 'de-DE' });
    });

    it('says which browser it runs in', () => {
        renderPanel();
        expect(screen.getByText(/Runs version 3 in Chromium/)).toBeInTheDocument();
    });

    it('warns when no online runner can run the chosen browser (review I4)', async () => {
        renderPanel();
        await screen.findByRole('combobox', { name: /Browser/ });
        await pick(/Browser/, 'Firefox');
        expect(screen.queryByText(/No online runner can run/)).not.toBeInTheDocument();
        await pick(/Browser/, /WebKit/);
        expect(await screen.findByText('No online runner can run WebKit (Safari): the run will wait until one with browser:webkit connects')).toBeInTheDocument();
    });
});

