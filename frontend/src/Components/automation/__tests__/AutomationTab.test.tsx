import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import theme from '../../../Theme/theme';
import { AutomationTab } from '../AutomationTab';
import { getVersion, listGroups, listRunners, listVersions } from '../../../api/automationApi';
import { getDataset } from '../../../api/datasetApi';
import { usePermissions } from '../../../Hooks/usePermissions';
import { Action, roleCan, Role } from '../../../permissions';

// AD-01/AD-11: the Automation tab on a saved test case. The editor, the run
// panel and the results list have their own tests; here they are stand-ins
// that show what the tab hands them.
jest.mock('../../../api/automationApi', () => ({ ...jest.requireActual('../../../api/automationApi'), listVersions: jest.fn(), getVersion: jest.fn(), listRunners: jest.fn(), listGroups: jest.fn() }));
jest.mock('../../../Hooks/usePermissions', () => ({ usePermissions: jest.fn() }));
jest.mock('../../../workbench/detail/AssigneeSelect', () => ({ useUserDirectory: () => ({ data: [{ id: 'kc-asha', username: 'asha' }] }) }));
jest.mock('../StepEditorDialog', () => ({
    StepEditorDialog: (p: any) =>
        p.open ? (
            <div role="dialog" aria-label="editor">
                base={p.baseVersion} steps={p.initialSpec ? p.initialSpec.steps.length : 'new'} columns={(p.dataColumns ?? []).join(',')}
                <button onClick={() => p.onSaved({ version: 4, testCaseId: 'TC-12' }, ['Element Login.SignIn is not in the object repository for shop yet'])}>fake save</button>
                <button onClick={() => p.onReload()}>fake reload</button>
                {p.notice ? <span>{p.notice}</span> : null}
            </div>
        ) : null
}));
jest.mock('../RunPanel', () => ({
    RunPanel: (p: any) => (
        <div data-testid="run-panel">
            run v{p.version} canRun={String(p.canRun)} protected={String(p.canRunProtected)}
            <button onClick={() => p.onFinished({ jobId: 'JOB-1', status: 'cancelled', steps: [], startedAt: null })}>fake cancelled</button>
            <button onClick={() => p.onFinished({ jobId: 'JOB-2', status: 'passed', steps: [], startedAt: '2026-12-25T10:00:00Z' })}>fake passed</button>
        </div>
    )
}));
jest.mock('../../../api/datasetApi', () => ({ getDataset: jest.fn() }));
jest.mock('../RecordPanel', () => ({
    RecordPanel: (p: any) =>
        p.open ? (
            <div role="dialog" aria-label="record">
                latest={p.latest ? `v${p.latest.version}:${p.latest.spec.steps.length}` : 'none'} dataset={String(p.datasetId)}
                <button onClick={() => p.onSaved(4, ['Element Cart.Go is not in the object repository for shop yet'])}>fake recorded</button>
                <button onClick={() => p.onBindDataset('ds-9')}>fake bind</button>
            </div>
        ) : null
}));
jest.mock('../AutomationResults', () => ({ AutomationResults: (p: any) => <div data-testid="results">results {p.testCaseId} await={String(p.awaitJobId)}</div> }));

const mockVersions = listVersions as jest.Mock;
const mockRunners = listRunners as jest.Mock;
const mockGetVersion = getVersion as jest.Mock;

function asRole(role: Role) {
    (usePermissions as jest.Mock).mockReturnValue({ role, isLoading: false, isError: false, can: (a: Action) => roleCan(role, a) });
}

const v = (version: number, steps: any[]) => ({
    testCaseId: 'TC-12',
    version,
    application: 'shop',
    createdBy: version === 1 ? 'kc-gone' : 'kc-asha',
    createdAt: '2026-12-2' + version + 'T10:00:00.000Z',
    spec: { spec: 'srckube/v1', testCase: 'TC-12', application: 'shop', steps }
});
const V1 = v(1, [{ open: { url: 'https://shop.test' } }]);
const V3 = v(3, [{ open: { url: 'https://shop.test' } }, { click: { element: 'Login.SignIn' } }, { expect: { element: 'Home.Banner', contains: 'Welcome' } }]);

function renderTab(props: Partial<React.ComponentProps<typeof AutomationTab>> = {}) {
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ThemeProvider theme={theme}>
                <AutomationTab testCaseId="TC-12" {...props} />
            </ThemeProvider>
        </QueryClientProvider>
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    mockGetVersion.mockImplementation(async (_tc: string, n: number) => (n === 1 ? V1 : V3));
    mockRunners.mockResolvedValue([]);
});

describe('step groups in the steps list (AD-05)', () => {
    it('names a used group by its shared step title', async () => {
        asRole('viewer');
        (listGroups as jest.Mock).mockResolvedValue([{ sharedStepId: 'SS-4', version: 1, title: 'Log in as admin', application: 'shop', params: ['user'] }]);
        mockGetVersion.mockResolvedValue(v(3, [{ useGroup: { group: 'SS-4', with: [{ name: 'user', value: 'ann' }] } }]));
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab();
        const list = await screen.findByRole('list', { name: 'Steps of version 3' });
        await waitFor(() => expect(within(list).getByRole('listitem')).toHaveTextContent('Use step group "Log in as admin" (SS-4) (user = "ann")'));
    });
});

describe('dataset columns in the editor (AD-04)', () => {
    it("hands the editor the bound dataset's columns", async () => {
        asRole('contributor');
        (getDataset as jest.Mock).mockResolvedValue({ _id: 'ds-1', title: 'Logins', columns: ['email', 'password'], rows: [] });
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab({ datasetId: 'ds-1' });
        await screen.findByRole('list', { name: 'Steps of version 3' });
        fireEvent.click(screen.getByRole('button', { name: 'Edit steps' }));
        await waitFor(() => expect(screen.getByRole('dialog', { name: 'editor' })).toHaveTextContent('columns=email,password'));
    });
});

describe('Record (RC-01)', () => {
    it('an author records into the latest version, with the case dataset, and sees the saved version', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        const onBindDataset = jest.fn().mockResolvedValue(undefined);
        renderTab({ datasetId: 'ds-1', onBindDataset });
        await screen.findByRole('list', { name: 'Steps of version 3' });
        fireEvent.click(await screen.findByRole('button', { name: 'Record' }));
        const dialog = screen.getByRole('dialog', { name: 'record' });
        expect(dialog).toHaveTextContent('latest=v3:3 dataset=ds-1');
        fireEvent.click(within(dialog).getByRole('button', { name: 'fake bind' }));
        expect(onBindDataset).toHaveBeenCalledWith('ds-9');
        fireEvent.click(within(dialog).getByRole('button', { name: 'fake recorded' }));
        expect(screen.queryByRole('dialog', { name: 'record' })).not.toBeInTheDocument();
        expect(screen.getByText('Saved version 4')).toBeInTheDocument();
        expect(screen.getByText(/Cart.Go is not in the object repository/)).toBeInTheDocument();
    });

    it('a first recording starts from nothing', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([]);
        renderTab();
        fireEvent.click(await screen.findByRole('button', { name: 'Record' }));
        expect(screen.getByRole('dialog', { name: 'record' })).toHaveTextContent('latest=none');
    });

    it('a viewer has no Record', async () => {
        asRole('viewer');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        await waitFor(() => expect(mockRunners).toHaveBeenCalled());
        expect(screen.queryByRole('button', { name: 'Record' })).not.toBeInTheDocument();
    });

    it('Record is hidden where automated runs are not available (production before the orchestrator)', async () => {
        asRole('contributor');
        mockRunners.mockRejectedValue({ response: { status: 404 } });
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        await waitFor(() => expect(mockRunners).toHaveBeenCalled());
        expect(screen.queryByRole('button', { name: 'Record' })).not.toBeInTheDocument();
    });

    it('Record is offered only on the latest version', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }, { ...V1, spec: undefined }]);
        renderTab();
        await screen.findByRole('button', { name: 'Record' });
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Version' }));
        fireEvent.click(screen.getByRole('option', { name: /^v1/ }));
        await screen.findByRole('list', { name: 'Steps of version 1' });
        expect(screen.queryByRole('button', { name: 'Record' })).not.toBeInTheDocument();
    });
});

describe('AutomationTab', () => {
    it('with no automated test, offers an author to create one', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([]);
        renderTab();
        expect(await screen.findByText('No automated test yet')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Create automated test' }));
        expect(screen.getByRole('dialog', { name: 'editor' })).toHaveTextContent('base=0 steps=new');
    });

    it('with no automated test, offers a viewer nothing to click', async () => {
        asRole('viewer');
        mockVersions.mockResolvedValue([]);
        renderTab();
        expect(await screen.findByText('No automated test yet')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Create automated test' })).not.toBeInTheDocument();
    });

    it('shows the latest version as sentences, with the run panel and results', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }, { ...V1, spec: undefined }]);
        renderTab();
        const list = await screen.findByRole('list', { name: 'Steps of version 3' });
        expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            'Open https://shop.test',
            'Click Login.SignIn',
            'Expect Home.Banner to contain "Welcome"'
        ]);
        expect(mockGetVersion).toHaveBeenCalledWith('TC-12', 3);
        expect(screen.getByTestId('run-panel')).toHaveTextContent('run v3 canRun=true protected=false');
        expect(screen.getByTestId('results')).toHaveTextContent('results TC-12');
    });

    it('names who saved each version by username, falling back to the id', async () => {
        asRole('viewer');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }, { ...V1, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Version' }));
        expect(screen.getByRole('option', { name: /^v3 \(latest\)/ })).toHaveTextContent(/by asha/);
        expect(screen.getByRole('option', { name: /^v1/ })).toHaveTextContent(/by kc-gone/);
    });

    it('opens the editor from the latest version', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }, { ...V1, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        fireEvent.click(screen.getByRole('button', { name: 'Edit steps' }));
        expect(screen.getByRole('dialog', { name: 'editor' })).toHaveTextContent('base=3 steps=3');
    });

    it('shows an older version read-only and restores it into the editor on top of the latest', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }, { ...V1, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Version' }));
        fireEvent.click(screen.getByRole('option', { name: /^v1/ }));
        expect(await screen.findByRole('list', { name: 'Steps of version 1' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Edit steps' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Restore into editor' }));
        expect(screen.getByRole('dialog', { name: 'editor' })).toHaveTextContent('base=3 steps=1');
    });

    it('after a save shows the new version and the server warnings', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        fireEvent.click(screen.getByRole('button', { name: 'Edit steps' }));
        mockVersions.mockResolvedValue([{ ...V3, version: 4, spec: undefined }, { ...V3, spec: undefined }]);
        fireEvent.click(screen.getByRole('button', { name: 'fake save' }));
        expect(await screen.findByText('Saved version 4')).toBeInTheDocument();
        expect(screen.getByText('Element Login.SignIn is not in the object repository for shop yet')).toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'editor' })).not.toBeInTheDocument();
        await waitFor(() => expect(mockGetVersion).toHaveBeenCalledWith('TC-12', 4));
    });

    it('gives a viewer the steps and results but no Edit, and the run panel no Run', async () => {
        asRole('viewer');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        expect(screen.queryByRole('button', { name: 'Edit steps' })).not.toBeInTheDocument();
        expect(screen.getByTestId('run-panel')).toHaveTextContent('canRun=false');
    });

    it('lets a manager run against protected environments', async () => {
        asRole('manager');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        expect(screen.getByTestId('run-panel')).toHaveTextContent('protected=true');
    });

    it('shows the server error when versions cannot be read', async () => {
        asRole('viewer');
        mockVersions.mockRejectedValue({ response: { status: 502, data: { error: 'Could not reach testRepoService' } } });
        renderTab();
        expect(await screen.findByText('Could not reach testRepoService')).toBeInTheDocument();
    });

    it('waits for a result only from a job that ran (review minor 2)', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        fireEvent.click(screen.getByRole('button', { name: 'fake cancelled' }));
        expect(screen.getByTestId('results')).toHaveTextContent('await=null');
        fireEvent.click(screen.getByRole('button', { name: 'fake passed' }));
        expect(screen.getByTestId('results')).toHaveTextContent('await=JOB-2');
    });

    it('a failed reload says so instead of doing nothing (review minor 1)', async () => {
        asRole('contributor');
        mockVersions.mockResolvedValue([{ ...V3, spec: undefined }]);
        renderTab();
        await screen.findByRole('list', { name: 'Steps of version 3' });
        fireEvent.click(screen.getByRole('button', { name: 'Edit steps' }));
        mockVersions.mockRejectedValue({ response: { status: 502, data: { error: 'Could not reach testRepoService' } } });
        fireEvent.click(screen.getByRole('button', { name: 'fake reload' }));
        expect(await screen.findByText('Reload failed: Could not reach testRepoService')).toBeInTheDocument();
    });
});
