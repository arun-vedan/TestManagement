import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import theme from '../../../Theme/theme';
import { StepEditorDialog, StepEditorDialogProps } from '../StepEditorDialog';
import { listElements, saveVersion, Element } from '../../../api/automationApi';
import { AutomationSpec } from '../../../automation/spec';

// AD-02/AD-03/AD-11/AD-12: the full-screen editor. Every network call is mocked.
jest.mock('../../../api/automationApi', () => {
    const actual = jest.requireActual('../../../api/automationApi');
    return { ...actual, listElements: jest.fn(), saveVersion: jest.fn() };
});
// OR-01: the picker can create an element; the dialog has its own tests.
jest.mock('../ElementFormDialog', () => ({
    ElementFormDialog: (p: any) =>
        p.open ? (
            <div role="dialog" aria-label="new element">
                app={p.application}
                <button onClick={() => p.onCreated({ elementId: 'EL-9', application: p.application, page: 'Cart', name: 'Checkout', locators: [] })}>fake create</button>
            </div>
        ) : null
}));

const mockListElements = listElements as jest.Mock;
const mockSave = saveVersion as jest.Mock;

const el = (page: string, name: string, application = 'shop'): Element => ({ elementId: `EL-${page}${name}`, application, page, name, locators: [] });

const stored: AutomationSpec = {
    spec: 'srckube/v1',
    testCase: 'TC-12',
    application: 'shop',
    steps: [{ open: { url: 'https://shop.test' } }, { click: { element: 'Login.SignIn' } }]
};

function renderEditor(props: Partial<StepEditorDialogProps> = {}) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onSaved = jest.fn();
    const onClose = jest.fn();
    const onReload = jest.fn();
    render(
        <QueryClientProvider client={queryClient}>
            <ThemeProvider theme={theme}>
                <StepEditorDialog
                    open
                    testCaseId="TC-12"
                    initialSpec={stored}
                    baseVersion={3}
                    environment={null}
                    onClose={onClose}
                    onSaved={onSaved}
                    onReload={onReload}
                    {...props}
                />
            </ThemeProvider>
        </QueryClientProvider>
    );
    return { onSaved, onClose, onReload };
}

const lastSavedSpec = (): AutomationSpec => mockSave.mock.calls[mockSave.mock.calls.length - 1][1];

beforeEach(() => {
    jest.clearAllMocks();
    mockListElements.mockResolvedValue([el('Login', 'Email'), el('Login', 'SignIn'), el('Home', 'Banner'), el('Other', 'Thing', 'crm')]);
    mockSave.mockResolvedValue({ data: { version: 4, testCaseId: 'TC-12', application: 'shop', spec: stored }, warnings: [] });
});

describe('StepEditorDialog', () => {
    it('starts a new test with one Open step and refuses to save without an application', async () => {
        renderEditor({ initialSpec: null, baseVersion: 0 });
        expect(screen.getAllByRole('group', { name: /^Step \d+$/ })).toHaveLength(1);
        expect(screen.getByRole('textbox', { name: 'URL' })).toHaveValue('');
        expect(screen.getByRole('button', { name: 'Save new version' })).toBeDisabled();
        userEvent.type(screen.getByRole('combobox', { name: 'Application' }), 'shop');
        expect(screen.getByRole('button', { name: 'Save new version' })).toBeEnabled();
    });

    it('says steps wait automatically', () => {
        renderEditor();
        expect(screen.getByText('Steps wait automatically for their element to be ready.')).toBeInTheDocument();
    });

    it('adds, edits, moves and deletes steps, and saves the spec against the base version', async () => {
        const { onSaved } = renderEditor();
        await waitFor(() => expect(mockListElements).toHaveBeenCalled());

        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        const third = screen.getByRole('group', { name: 'Step 3' });
        // A new step is a Click; make it an Expect on Home.Banner containing "Welcome".
        fireEvent.mouseDown(within(third).getByRole('combobox', { name: 'Keyword' }));
        fireEvent.click(screen.getByRole('option', { name: 'Expect' }));
        userEvent.type(within(third).getByRole('combobox', { name: 'Element' }), 'Banner');
        fireEvent.click(await screen.findByRole('option', { name: 'Home.Banner' }));
        fireEvent.mouseDown(within(third).getByRole('combobox', { name: 'Check' }));
        fireEvent.click(screen.getByRole('option', { name: 'contains' }));
        userEvent.type(within(third).getByRole('textbox', { name: 'Text' }), 'Welcome');

        // Move it above the click, then delete the open step.
        fireEvent.click(within(third).getByRole('button', { name: 'Move step 3 up' }));
        fireEvent.click(within(screen.getByRole('group', { name: 'Step 1' })).getByRole('button', { name: 'Delete step 1' }));

        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
        expect(mockSave).toHaveBeenCalledWith(
            'TC-12',
            {
                spec: 'srckube/v1',
                testCase: 'TC-12',
                application: 'shop',
                steps: [{ expect: { element: 'Home.Banner', contains: 'Welcome' } }, { click: { element: 'Login.SignIn' } }]
            },
            3
        );
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }), []));
    });

    it('keeps an element when the keyword changes, and lists only the application\'s elements', async () => {
        renderEditor();
        await waitFor(() => expect(mockListElements).toHaveBeenCalled());
        const second = screen.getByRole('group', { name: 'Step 2' });
        fireEvent.mouseDown(within(second).getByRole('combobox', { name: 'Keyword' }));
        fireEvent.click(screen.getByRole('option', { name: 'Fill' }));
        expect(within(second).getByRole('combobox', { name: 'Element' })).toHaveValue('Login.SignIn');
        userEvent.type(within(second).getByRole('textbox', { name: 'Value' }), 'x');
        fireEvent.mouseDown(within(second).getByRole('combobox', { name: 'Element' }));
        expect(screen.queryByRole('option', { name: 'Other.Thing' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(mockSave).toHaveBeenCalled());
        expect(lastSavedSpec().steps[1]).toEqual({ fill: { element: 'Login.SignIn', value: 'x' } });
    });

    it('shows lint warnings as the steps change', async () => {
        renderEditor();
        expect(await screen.findByText('The test has no assertion (an Expect step)')).toBeInTheDocument();
    });

    it('flags a step whose element the repository no longer has', async () => {
        mockListElements.mockResolvedValue([el('Home', 'Banner')]);
        renderEditor();
        expect(await screen.findByText('Step 2: Login.SignIn is not in the object repository for shop')).toBeInTheDocument();
        expect(within(screen.getByRole('group', { name: 'Step 2' })).getByRole('combobox', { name: 'Element' })).toHaveValue('Login.SignIn');
    });

    it('shows the server\'s warnings after a save', async () => {
        mockSave.mockResolvedValueOnce({ data: { version: 4 }, warnings: ['Element Login.SignIn is not in the object repository for shop yet'] });
        const { onSaved } = renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }), ['Element Login.SignIn is not in the object repository for shop yet']));
    });

    it('shows a field error against its step', async () => {
        mockSave.mockRejectedValueOnce({
            response: { status: 400, data: { error: 'The test is not a valid srckube/v1 spec', errors: [{ path: 'steps[1].click.element', message: 'must be an element name such as Login.SignIn, not a selector' }] } }
        });
        renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        const second = screen.getByRole('group', { name: 'Step 2' });
        expect(await within(second).findByText('must be an element name such as Login.SignIn, not a selector')).toBeInTheDocument();
        expect(screen.getByText('The test is not a valid srckube/v1 spec')).toBeInTheDocument();
    });

    it('on a 409 says someone else saved, offers a reload, and keeps the steps', async () => {
        mockSave.mockRejectedValueOnce({ response: { status: 409, data: { error: 'TC-12 was changed by someone else (now version 4); reload it' } } });
        const { onReload, onSaved } = renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        expect(await screen.findByText('TC-12 was changed by someone else (now version 4); reload it')).toBeInTheDocument();
        expect(screen.getAllByRole('group', { name: /^Step \d+$/ })).toHaveLength(3);
        expect(onSaved).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Reload latest' }));
        expect(onReload).toHaveBeenCalled();
    });

    it('shows an API step read-only and saves it unchanged', async () => {
        const api = { apiRequest: { method: 'POST' as const, url: '/api/login', body: { user: 'a' }, save: { token: '$.token' } } };
        renderEditor({ initialSpec: { ...stored, steps: [api, { expect: { element: 'Home.Banner', visible: true } }] } });
        const first = screen.getByRole('group', { name: 'Step 1' });
        expect(within(first).getByText('Call POST /api/login (API step)')).toBeInTheDocument();
        expect(within(first).queryByRole('combobox', { name: 'Keyword' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(mockSave).toHaveBeenCalled());
        expect(lastSavedSpec().steps[0]).toEqual(api);
    });

    it('cannot delete the last remaining step', () => {
        renderEditor({ initialSpec: { ...stored, steps: [{ open: { url: 'x' } }] } });
        expect(screen.getByRole('button', { name: 'Delete step 1' })).toBeDisabled();
    });

    it('Escape in a field does not close the editor and lose the steps (review I1)', () => {
        const { onClose } = renderEditor();
        const url = screen.getByRole('textbox', { name: 'URL' });
        fireEvent.keyDown(url, { key: 'Escape', code: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getAllByRole('group', { name: /^Step \d+$/ })).toHaveLength(2);
    });

    it('closing with unsaved changes asks first; keeping on editing keeps them (review I1)', async () => {
        const { onClose } = renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(onClose).not.toHaveBeenCalled();
        const confirm = screen.getByRole('alertdialog', { name: 'Discard your changes?' });
        fireEvent.click(within(confirm).getByRole('button', { name: 'Keep editing' }));
        // The editor is aria-hidden until the confirmation's exit transition ends.
        await waitFor(() => expect(screen.getAllByRole('group', { name: /^Step \d+$/ })).toHaveLength(3));
        fireEvent.click(screen.getByRole('button', { name: 'Close editor' }));
        fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('closing with no changes closes at once', () => {
        const { onClose } = renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a field error is dropped once the steps are rearranged, so it never lands on the wrong step', async () => {
        mockSave.mockRejectedValueOnce({ response: { status: 400, data: { error: 'Invalid', errors: [{ path: 'steps[1].click.element', message: 'bad element' }] } } });
        renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        expect(await screen.findByText('bad element')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Move step 2 up' }));
        expect(screen.queryByText('bad element')).not.toBeInTheDocument();
    });

    it("a step's New element creates one in the test's application and puts it on that step", async () => {
        renderEditor();
        await waitFor(() => expect(mockListElements).toHaveBeenCalled());
        fireEvent.click(screen.getByRole('button', { name: 'New element for step 2' }));
        const dialog = screen.getByRole('dialog', { name: 'new element' });
        expect(dialog).toHaveTextContent('app=shop');
        fireEvent.click(within(dialog).getByRole('button', { name: 'fake create' }));
        expect(screen.queryByRole('dialog', { name: 'new element' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(mockSave).toHaveBeenCalled());
        expect(lastSavedSpec().steps[1]).toEqual({ click: { element: 'Cart.Checkout' } });
    });

    it('New element waits for an application', async () => {
        renderEditor({ initialSpec: null, baseVersion: 0 });
        fireEvent.change(screen.getByRole('textbox', { name: 'URL' }), { target: { value: 'x' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        expect(screen.getByRole('button', { name: 'New element for step 2' })).toBeDisabled();
    });
});
