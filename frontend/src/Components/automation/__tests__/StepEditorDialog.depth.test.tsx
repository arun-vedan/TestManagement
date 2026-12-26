import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import theme from '../../../Theme/theme';
import { StepEditorDialog, StepEditorDialogProps } from '../StepEditorDialog';
import { listElements, listGroups, saveGroupVersion, saveVersion, Element } from '../../../api/automationApi';
import { AutomationSpec } from '../../../automation/spec';

// Phase 1 editor depth (AD-04 – AD-07): the new rows, the value picker, step
// groups. Every network call is mocked.
jest.mock('../../../api/automationApi', () => ({
    ...jest.requireActual('../../../api/automationApi'),
    listElements: jest.fn(),
    saveVersion: jest.fn(),
    listGroups: jest.fn(),
    saveGroupVersion: jest.fn()
}));

const el = (page: string, name: string): Element => ({ elementId: `EL-${page}${name}`, application: 'shop', page, name, locators: [] });
const stored: AutomationSpec = { spec: 'srckube/v1', testCase: 'TC-12', application: 'shop', steps: [{ open: { url: 'https://shop.test' } }, { click: { element: 'Login.SignIn' } }] };

function renderEditor(props: Partial<StepEditorDialogProps> = {}) {
    const onSaved = jest.fn();
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ThemeProvider theme={theme}>
                <StepEditorDialog
                    open
                    testCaseId="TC-12"
                    initialSpec={stored}
                    baseVersion={3}
                    environment={{ name: 'Staging', url: 'https://staging.test', variables: ['region'], secrets: ['password'] }}
                    dataColumns={['email']}
                    onClose={jest.fn()}
                    onSaved={onSaved}
                    onReload={jest.fn()}
                    {...props}
                />
            </ThemeProvider>
        </QueryClientProvider>
    );
    return { onSaved };
}

const savedSteps = () => (saveVersion as jest.Mock).mock.calls[0][1].steps;
const step = (n: number) => screen.getByRole('group', { name: `Step ${n}` });
async function pick(row: HTMLElement, label: string, option: string) {
    fireEvent.mouseDown(within(row).getByRole('combobox', { name: label }));
    fireEvent.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
    jest.clearAllMocks();
    (listElements as jest.Mock).mockResolvedValue([el('Login', 'Email'), el('Login', 'SignIn'), el('Order', 'Number')]);
    (listGroups as jest.Mock).mockResolvedValue([{ sharedStepId: 'SS-4', version: 2, title: 'Log in as admin', application: 'shop', params: ['user'] }]);
    (saveVersion as jest.Mock).mockResolvedValue({ data: { version: 4 }, warnings: [] });
    (saveGroupVersion as jest.Mock).mockResolvedValue({ data: { version: 1 }, warnings: [] });
});

describe('StepEditorDialog editor depth', () => {
    it('Wait and Use group appear only with Advanced on', async () => {
        renderEditor();
        fireEvent.mouseDown(within(step(2)).getByRole('combobox', { name: 'Keyword' }));
        expect(screen.queryByRole('option', { name: 'Wait' })).not.toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Check URL' })).toBeInTheDocument();
        fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
        fireEvent.click(screen.getByRole('checkbox', { name: 'Advanced' }));
        fireEvent.mouseDown(within(step(2)).getByRole('combobox', { name: 'Keyword' }));
        expect(screen.getByRole('option', { name: 'Wait' })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Use group' })).toBeInTheDocument();
    });

    it('authors value, attribute and count checks, a URL check and a capture (AD-04, AD-06)', async () => {
        renderEditor();
        await waitFor(() => expect(listElements).toHaveBeenCalled());
        await pick(step(2), 'Keyword', 'Expect');
        await pick(step(2), 'Check', 'has the value');
        userEvent.type(within(step(2)).getByRole('textbox', { name: 'Value' }), '2');
        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        await pick(step(3), 'Keyword', 'Expect');
        fireEvent.change(within(step(3)).getByRole('combobox', { name: 'Element' }), { target: { value: 'Login.SignIn' } });
        fireEvent.click(await screen.findByRole('option', { name: 'Login.SignIn' }));
        await pick(step(3), 'Check', 'has the attribute');
        userEvent.type(within(step(3)).getByRole('textbox', { name: 'Attribute' }), 'aria-busy');
        userEvent.type(within(step(3)).getByRole('textbox', { name: 'Equals' }), 'false');
        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        await pick(step(4), 'Keyword', 'Expect');
        fireEvent.change(within(step(4)).getByRole('combobox', { name: 'Element' }), { target: { value: 'Login.SignIn' } });
        fireEvent.click(await screen.findByRole('option', { name: 'Login.SignIn' }));
        await pick(step(4), 'Check', 'matches how many');
        fireEvent.change(within(step(4)).getByRole('spinbutton', { name: 'Count' }), { target: { value: '0' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        await pick(step(5), 'Keyword', 'Check URL');
        userEvent.type(within(step(5)).getByRole('textbox', { name: 'Text' }), '/cart');
        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        await pick(step(6), 'Keyword', 'Capture');
        fireEvent.change(within(step(6)).getByRole('combobox', { name: 'Element' }), { target: { value: 'Order' } });
        fireEvent.click(await screen.findByRole('option', { name: 'Order.Number' }));
        userEvent.type(within(step(6)).getByRole('textbox', { name: 'Save as' }), 'orderNo');
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(saveVersion).toHaveBeenCalled());
        expect(savedSteps().slice(1)).toEqual([
            { expect: { element: 'Login.SignIn', value: '2' } },
            { expect: { element: 'Login.SignIn', attribute: { name: 'aria-busy', equals: 'false' } } },
            { expect: { element: 'Login.SignIn', count: 0 } },
            { expectUrl: { contains: '/cart' } },
            { capture: { element: 'Order.Number', as: 'orderNo' } }
        ]);
    }, 20000);

    it('authors explicit waits (AD-07)', async () => {
        renderEditor();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Advanced' }));
        await pick(step(2), 'Keyword', 'Wait');
        await pick(step(2), 'Until', 'is hidden');
        fireEvent.change(within(step(2)).getByRole('spinbutton', { name: 'Up to (s)' }), { target: { value: '20' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
        await pick(step(3), 'Keyword', 'Wait');
        await pick(step(3), 'Wait for', 'a number of seconds');
        fireEvent.change(within(step(3)).getByRole('spinbutton', { name: 'Seconds' }), { target: { value: '2' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(saveVersion).toHaveBeenCalled());
        expect(savedSteps().slice(1)).toEqual([{ wait: { element: 'Login.SignIn', until: 'hidden', timeoutSeconds: 20 } }, { wait: { seconds: 2 } }]);
    });

    it('Insert value offers data columns, environment variables, secrets and earlier captures, and inserts the reference (AD-04)', async () => {
        renderEditor({ initialSpec: { ...stored, steps: [{ capture: { element: 'Order.Number', as: 'orderNo' } }, { fill: { element: 'Login.Email', value: 'id ' } }] } });
        fireEvent.click(within(step(2)).getByRole('button', { name: 'Insert value into Value' }));
        const menu = screen.getByRole('menu');
        expect(within(menu).getByRole('menuitem', { name: 'Data: email' })).toBeInTheDocument();
        expect(within(menu).getByRole('menuitem', { name: 'Environment: baseUrl' })).toBeInTheDocument();
        expect(within(menu).getByRole('menuitem', { name: 'Environment: region' })).toBeInTheDocument();
        expect(within(menu).getByRole('menuitem', { name: 'Secret: password' })).toBeInTheDocument();
        fireEvent.click(within(menu).getByRole('menuitem', { name: 'Variable: orderNo' }));
        expect(within(step(2)).getByRole('textbox', { name: 'Value' })).toHaveValue('id ${vars.orderNo}');
    });

    it('a step uses a group and passes its parameters (AD-05)', async () => {
        renderEditor();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Advanced' }));
        await pick(step(2), 'Keyword', 'Use group');
        await pick(step(2), 'Group', 'Log in as admin (SS-4)');
        userEvent.type(within(step(2)).getByRole('textbox', { name: 'user' }), 'ann');
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(saveVersion).toHaveBeenCalled());
        expect(savedSteps()[1]).toEqual({ useGroup: { group: 'SS-4', with: [{ name: 'user', value: 'ann' }] } });
    });

    it('in group mode, edits the parameters and saves a step group version (AD-05)', async () => {
        const { onSaved } = renderEditor({
            initialSpec: { ...stored, steps: [{ fill: { element: 'Login.Email', value: '' } }] },
            baseVersion: 0,
            group: { sharedStepId: 'SS-4', title: 'Log in as admin', params: [] }
        });
        expect(screen.getByText(/Step group · Log in as admin/)).toBeInTheDocument();
        userEvent.type(screen.getByRole('textbox', { name: 'Parameters' }), 'user');
        fireEvent.click(within(step(1)).getByRole('button', { name: 'Insert value into Value' }));
        fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Parameter: user' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save new version' }));
        await waitFor(() => expect(saveGroupVersion).toHaveBeenCalled());
        expect(saveGroupVersion).toHaveBeenCalledWith(
            'SS-4',
            { spec: 'srckube/v1', group: 'SS-4', application: 'shop', params: ['user'], steps: [{ fill: { element: 'Login.Email', value: '${params.user}' } }] },
            0
        );
        expect(saveVersion).not.toHaveBeenCalled();
        await waitFor(() => expect(onSaved).toHaveBeenCalled());
    });

    it('keeps unsaved group edits when the parent re-renders with an equal group (review I1)', async () => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const props = (group: { sharedStepId: string; title: string; params: string[] }) => (
            <QueryClientProvider client={client}>
                <ThemeProvider theme={theme}>
                    <StepEditorDialog open testCaseId="" initialSpec={null} baseVersion={0} environment={null} group={group} onClose={jest.fn()} onSaved={jest.fn()} onReload={jest.fn()} />
                </ThemeProvider>
            </QueryClientProvider>
        );
        const view = render(props({ sharedStepId: 'SS-4', title: 'Log in', params: [] }));
        userEvent.type(screen.getByRole('textbox', { name: 'URL' }), 'https://x.test');
        userEvent.type(screen.getByRole('textbox', { name: 'Parameters' }), 'user');
        view.rerender(props({ sharedStepId: 'SS-4', title: 'Log in', params: [] }));
        expect(screen.getByRole('textbox', { name: 'URL' })).toHaveValue('https://x.test');
        expect(screen.getByRole('textbox', { name: 'Parameters' })).toHaveValue('user');
    });

    it('in group mode, the group being edited is not offered to Use group (review minor)', async () => {
        renderEditor({ initialSpec: { ...stored, steps: [{ useGroup: { group: '' } }] }, baseVersion: 0, group: { sharedStepId: 'SS-4', title: 'Log in as admin', params: [] } });
        await waitFor(() => expect(listGroups).toHaveBeenCalled());
        fireEvent.mouseDown(within(step(1)).getByRole('combobox', { name: /Group/ }));
        expect(screen.queryByRole('option', { name: 'Log in as admin (SS-4)' })).not.toBeInTheDocument();
    });
});

