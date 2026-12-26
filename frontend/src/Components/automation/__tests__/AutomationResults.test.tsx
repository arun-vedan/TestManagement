import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import theme from '../../../Theme/theme';
import { AutomationResults } from '../AutomationResults';
import { getAutomationResults, AutomationResult } from '../../../api/automationApi';

// RS-02: the case's past automated results, each expandable to its steps.
jest.mock('../../../api/automationApi', () => ({ ...jest.requireActual('../../../api/automationApi'), getAutomationResults: jest.fn() }));
const mockResults = getAutomationResults as jest.Mock;

const result = (over: Partial<AutomationResult> = {}): AutomationResult => ({
    runId: 'r1',
    runName: 'Run-9',
    testCaseId: 'TC-12',
    status: 'Fail',
    automationJobId: 'JOB-4',
    automationVersion: 3,
    environmentName: 'Staging',
    finishedAt: '2026-12-25T10:00:04.000Z',
    durationMs: 4200,
    errorMessage: 'Home.Banner is not visible',
    automationSteps: [
        { index: 0, keyword: 'open', summary: 'Open https://shop.test', status: 'passed', durationMs: 120 },
        { index: 1, keyword: 'expect', summary: 'Expect Home.Banner to be visible', status: 'failed', durationMs: 4000, errorMessage: 'Home.Banner is not visible' }
    ],
    ...over
});

function renderResults(props: Partial<React.ComponentProps<typeof AutomationResults>> = {}) {
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ThemeProvider theme={theme}>
                <AutomationResults testCaseId="TC-12" pollMs={20} {...props} />
            </ThemeProvider>
        </QueryClientProvider>
    );
}

beforeEach(() => jest.clearAllMocks());

describe('AutomationResults', () => {
    it('lists results with status, version, environment, run and duration, and expands to steps', async () => {
        mockResults.mockResolvedValue([result(), result({ runId: 'r2', runName: 'Run-8', status: 'Pass', automationJobId: 'JOB-3', errorMessage: undefined, automationSteps: [] })]);
        renderResults();
        const first = await screen.findByRole('button', { name: /Fail.*v3.*Staging.*Run-9.*4\.2 s/ });
        expect(screen.getByRole('button', { name: /Pass.*Run-8/ })).toBeInTheDocument();
        // The status is shown and announced once, not by both the chip and the
        // line (Chrome named the row "PassPass · v1 …": its accessible name
        // takes the aria-hidden chip's text too, which jsdom's does not).
        expect(first.textContent?.match(/Fail/g)).toHaveLength(1);
        fireEvent.click(first);
        const region = await screen.findByRole('region', { name: /Run-9/ });
        expect(within(region).getByText('1. Open https://shop.test')).toBeInTheDocument();
        expect(within(region).getByText('2. Expect Home.Banner to be visible')).toBeInTheDocument();
        expect(within(region).getAllByText('Home.Banner is not visible').length).toBeGreaterThan(0);
        expect(mockResults).toHaveBeenCalledWith('TC-12');
    });

    it('labels an iteration of a data-driven run with its row (PB-06)', async () => {
        mockResults.mockResolvedValue([result({ iterationIndex: 1, iterationValues: { email: 'bob@example.com' } })]);
        renderResults();
        expect(await screen.findByRole('button', { name: /Run-9 · iteration 1 \(email = bob@example.com\)/ })).toBeInTheDocument();
    });

    it('says when there are none', async () => {
        mockResults.mockResolvedValue([]);
        renderResults();
        expect(await screen.findByText('No automated results yet')).toBeInTheDocument();
    });

    it('keeps refreshing until the awaited job\'s result arrives, then stops', async () => {
        mockResults.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([result({ automationJobId: 'JOB-9' })]);
        renderResults({ awaitJobId: 'JOB-9' });
        expect(await screen.findByRole('button', { name: /Run-9/ })).toBeInTheDocument();
        const calls = mockResults.mock.calls.length;
        await new Promise((r) => setTimeout(r, 120));
        expect(mockResults.mock.calls.length).toBe(calls);
    });

    it('shows the server error', async () => {
        mockResults.mockRejectedValue({ response: { status: 500, data: { error: 'Database unavailable' } } });
        renderResults();
        await waitFor(() => expect(screen.getByText('Database unavailable')).toBeInTheDocument());
    });
});
