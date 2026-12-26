import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GroupAutomationButton } from '../GroupAutomationButton';
import { getGroup } from '../../../api/automationApi';

// AD-05: a shared step's automated steps are edited from the shared steps list.
jest.mock('../../../api/automationApi', () => ({ ...jest.requireActual('../../../api/automationApi'), getGroup: jest.fn() }));
jest.mock('../StepEditorDialog', () => ({
    StepEditorDialog: (p: any) =>
        p.open ? (
            <div role="dialog" aria-label="group editor">
                group={p.group.sharedStepId} title={p.group.title} params={p.group.params.join(',')} base={p.baseVersion} steps={p.initialSpec ? p.initialSpec.steps.length : 'new'} app={p.initialSpec?.application ?? ''}
                <button onClick={() => p.onSaved({ version: 3 }, ['Element X.Y is not in the object repository for shop yet'])}>fake save</button>
            </div>
        ) : null
}));
const mockGet = getGroup as jest.Mock;

function renderButton() {
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <GroupAutomationButton sharedStepId="SS-4" title="Log in as admin" />
        </QueryClientProvider>
    );
}

beforeEach(() => jest.clearAllMocks());

describe('GroupAutomationButton', () => {
    it('opens the latest automated steps of the shared step in the editor', async () => {
        mockGet.mockResolvedValue({ sharedStepId: 'SS-4', version: 2, application: 'shop', params: ['user'], group: { spec: 'srckube/v1', group: 'SS-4', application: 'shop', params: ['user'], steps: [{ click: { element: 'Login.SignIn' } }] } });
        renderButton();
        fireEvent.click(screen.getByRole('button', { name: 'Automate Log in as admin' }));
        const dialog = await screen.findByRole('dialog', { name: 'group editor' });
        expect(dialog).toHaveTextContent('group=SS-4 title=Log in as admin params=user base=2 steps=1 app=shop');
        fireEvent.click(screen.getByRole('button', { name: 'fake save' }));
        expect(await screen.findByText(/Saved version 3/)).toBeInTheDocument();
        expect(screen.getByText(/X.Y is not in the object repository/)).toBeInTheDocument();
    });

    it('starts empty when the shared step has no automated steps yet', async () => {
        mockGet.mockRejectedValue({ response: { status: 404, data: { error: 'SS-4 has no automated steps' } } });
        renderButton();
        fireEvent.click(screen.getByRole('button', { name: 'Automate Log in as admin' }));
        expect(await screen.findByRole('dialog', { name: 'group editor' })).toHaveTextContent('params= base=0 steps=new');
    });

    it('shows any other failure', async () => {
        mockGet.mockRejectedValue({ response: { status: 500, data: { error: 'automationService is down' } } });
        renderButton();
        fireEvent.click(screen.getByRole('button', { name: 'Automate Log in as admin' }));
        await waitFor(() => expect(screen.getByText('automationService is down')).toBeInTheDocument());
    });
});
