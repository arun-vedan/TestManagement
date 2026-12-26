import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ElementDetail } from '../ElementDetail';
import { deleteElement, getElementUsage, updateElementLocators } from '../../../api/automationApi';

// OR-02/OR-03: one element, its ranked locators and where it is used.
jest.mock('../../../api/automationApi', () => ({
    ...jest.requireActual('../../../api/automationApi'),
    getElementUsage: jest.fn(),
    updateElementLocators: jest.fn(),
    deleteElement: jest.fn()
}));
const mockUsage = getElementUsage as jest.Mock;
const mockUpdate = updateElementLocators as jest.Mock;
const mockDelete = deleteElement as jest.Mock;

const SIGN_IN = {
    elementId: 'EL-4',
    application: 'shop',
    page: 'Login',
    name: 'SignIn',
    locators: [
        { strategy: 'css', value: '#sign-in' },
        { strategy: 'testId', value: 'sign-in' }
    ]
};

const USAGE = [
    { testCaseId: 'TC-12', version: 3, steps: [{ index: 2, step: { click: { element: 'Login.SignIn' } } }] },
    { testCaseId: 'TC-15', version: 1, steps: [{ index: 0, step: { expect: { element: 'Login.SignIn', visible: true } } }] }
];

function renderDetail(props: Partial<React.ComponentProps<typeof ElementDetail>> = {}) {
    const onSaved = jest.fn();
    const onDeleted = jest.fn();
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ElementDetail element={SIGN_IN} canAuthor canDelete onSaved={onSaved} onDeleted={onDeleted} {...props} />
        </QueryClientProvider>
    );
    return { onSaved, onDeleted };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockUsage.mockResolvedValue(USAGE);
});

describe('ElementDetail', () => {
    it('names the element and lists the tests and steps that use it', async () => {
        renderDetail();
        expect(screen.getByRole('heading', { name: 'Login.SignIn' })).toBeInTheDocument();
        expect(screen.getByText('shop')).toBeInTheDocument();
        expect(await screen.findByText('Used by 2 tests')).toBeInTheDocument();
        expect(mockUsage).toHaveBeenCalledWith('shop', 'Login.SignIn');
        expect(screen.getByText(/TC-12/)).toBeInTheDocument();
        expect(screen.getByText(/Step 3: Click Login.SignIn/)).toBeInTheDocument();
        expect(screen.getByText(/Step 1: Expect Login.SignIn to be visible/)).toBeInTheDocument();
    });

    it('says when no test uses it', async () => {
        mockUsage.mockResolvedValue([]);
        renderDetail();
        expect(await screen.findByText('Not used by any automated test yet')).toBeInTheDocument();
    });

    it('saves reordered locators, which every test picks up on its next run', async () => {
        const reordered = [SIGN_IN.locators[1], SIGN_IN.locators[0]];
        mockUpdate.mockResolvedValueOnce({ ...SIGN_IN, locators: reordered });
        const { onSaved } = renderDetail();
        expect(screen.getByRole('button', { name: 'Save locators' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Move locator 2 up' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save locators' }));
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('EL-4', reordered));
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ locators: reordered })));
        expect(await screen.findByText(/Saved/)).toBeInTheDocument();
    });

    it('Revert puts the saved locators back', () => {
        renderDetail();
        fireEvent.click(screen.getByRole('button', { name: 'Remove locator 1' }));
        expect(screen.getByLabelText('Locator 1 value')).toHaveValue('sign-in');
        fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
        expect(screen.getByLabelText('Locator 1 value')).toHaveValue('#sign-in');
    });

    it('refuses to save a blank locator and shows the server error otherwise', async () => {
        renderDetail();
        fireEvent.change(screen.getByLabelText('Locator 1 value'), { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save locators' }));
        expect(await screen.findByText('Locator 1 needs a value')).toBeInTheDocument();
        expect(mockUpdate).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Locator 1 value'), { target: { value: '#x' } });
        mockUpdate.mockRejectedValueOnce({ response: { status: 403, data: { error: 'You may not change elements' } } });
        fireEvent.click(screen.getByRole('button', { name: 'Save locators' }));
        expect(await screen.findByText('You may not change elements')).toBeInTheDocument();
    });

    it('asks before deleting, naming the tests that will lose the element', async () => {
        mockDelete.mockResolvedValueOnce(undefined);
        const { onDeleted } = renderDetail();
        await screen.findByText('Used by 2 tests');
        fireEvent.click(screen.getByRole('button', { name: 'Delete element' }));
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText(/TC-12, TC-15/)).toBeInTheDocument();
        expect(mockDelete).not.toHaveBeenCalled();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('EL-4'));
        await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    });

    it('is read-only for someone who cannot author or delete', async () => {
        renderDetail({ canAuthor: false, canDelete: false });
        await screen.findByText('Used by 2 tests');
        expect(screen.getByLabelText('Locator 1 value')).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Save locators' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Delete element' })).not.toBeInTheDocument();
    });

    it('keeps the Saved message when the parent hands back the saved element (found in the browser check)', async () => {
        const reordered = [SIGN_IN.locators[1], SIGN_IN.locators[0]];
        mockUpdate.mockResolvedValueOnce({ ...SIGN_IN, locators: reordered });
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        function Parent() {
            const [element, setElement] = require('react').useState(SIGN_IN);
            return <ElementDetail element={element} canAuthor canDelete onSaved={setElement} onDeleted={() => undefined} />;
        }
        render(
            <QueryClientProvider client={client}>
                <Parent />
            </QueryClientProvider>
        );
        fireEvent.click(screen.getByRole('button', { name: 'Move locator 2 up' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save locators' }));
        await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });
        expect(screen.getByText(/Saved\. Every test/)).toBeInTheDocument();
        expect(screen.getByLabelText('Locator 1 value')).toHaveValue('sign-in');
        expect(screen.getByRole('button', { name: 'Save locators' })).toBeDisabled();
    });

    it('does not call the element unused while its usage is still loading (review I1)', () => {
        mockUsage.mockReturnValue(new Promise(() => undefined));
        renderDetail();
        fireEvent.click(screen.getByRole('button', { name: 'Delete element' }));
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).queryByText(/No automated test uses/)).not.toBeInTheDocument();
        expect(within(dialog).getByText(/Checking which tests use it/)).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeDisabled();
    });

    it('warns that tests may use it when usage could not be checked (review I1)', async () => {
        mockUsage.mockRejectedValue({ response: { status: 502, data: { error: 'automationService is unavailable' } } });
        renderDetail();
        await screen.findByText('automationService is unavailable');
        fireEvent.click(screen.getByRole('button', { name: 'Delete element' }));
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).queryByText(/No automated test uses/)).not.toBeInTheDocument();
        expect(within(dialog).getByText(/could not be checked/)).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled();
    });
});
