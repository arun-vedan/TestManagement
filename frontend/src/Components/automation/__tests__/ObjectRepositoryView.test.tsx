import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ObjectRepositoryView } from '../ObjectRepositoryView';
import { getUsageCounts, listElements } from '../../../api/automationApi';
import { usePermissions } from '../../../Hooks/usePermissions';
import { Action, roleCan, Role } from '../../../permissions';

// OR-01/OR-03: the object repository screen. The detail pane and the create
// dialog have their own tests; here they are stand-ins.
jest.mock('../../../api/automationApi', () => ({ ...jest.requireActual('../../../api/automationApi'), listElements: jest.fn(), getUsageCounts: jest.fn() }));
jest.mock('../../../Hooks/usePermissions', () => ({ usePermissions: jest.fn() }));
jest.mock('../ElementDetail', () => ({
    ElementDetail: (p: any) => (
        <div data-testid="detail">
            {p.element.page}.{p.element.name} author={String(p.canAuthor)} delete={String(p.canDelete)}
            <button onClick={() => p.onDeleted()}>fake delete</button>
        </div>
    )
}));
jest.mock('../ElementFormDialog', () => ({
    ElementFormDialog: (p: any) =>
        p.open ? (
            <div role="dialog" aria-label="new element">
                <button onClick={() => p.onCreated({ elementId: 'EL-9', application: 'shop', page: 'Cart', name: 'Checkout', locators: [] })}>fake create</button>
            </div>
        ) : null
}));

const mockList = listElements as jest.Mock;
const mockCounts = getUsageCounts as jest.Mock;

const ELEMENTS = [
    { elementId: 'EL-1', application: 'shop', page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] },
    { elementId: 'EL-2', application: 'shop', page: 'Login', name: 'SignIn', locators: [{ strategy: 'css', value: '#s' }] },
    { elementId: 'EL-3', application: 'admin', page: 'Home', name: 'Menu', locators: [{ strategy: 'css', value: '#m' }] }
];

function asRole(role: Role) {
    (usePermissions as jest.Mock).mockReturnValue({ role, isLoading: false, isError: false, can: (a: Action) => roleCan(role, a) });
}

function renderView() {
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ObjectRepositoryView />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    asRole('contributor');
    mockList.mockResolvedValue(ELEMENTS);
    mockCounts.mockImplementation(async (app: string) => (app === 'shop' ? [{ element: 'Login.SignIn', tests: 2 }] : []));
});

describe('ObjectRepositoryView', () => {
    it('shows applications, their pages and elements, with how many tests use each', async () => {
        renderView();
        const tree = await screen.findByRole('navigation', { name: 'Elements by application and page' });
        expect(within(tree).getByText('admin')).toBeInTheDocument();
        expect(within(tree).getByText('shop')).toBeInTheDocument();
        expect(within(tree).getByText('Login')).toBeInTheDocument();
        const signIn = within(tree).getByRole('button', { name: /SignIn/ });
        await waitFor(() => expect(within(signIn).getByText('2 tests')).toBeInTheDocument());
        expect(within(within(tree).getByRole('button', { name: /Email/ })).queryByText(/tests?$/)).not.toBeInTheDocument();
    });

    it('opens an element in the detail pane with the permissions of the role', async () => {
        renderView();
        fireEvent.click(await screen.findByRole('button', { name: /SignIn/ }));
        expect(screen.getByTestId('detail')).toHaveTextContent('Login.SignIn author=true delete=false');
    });

    it('filters by name, page or application', async () => {
        renderView();
        await screen.findByRole('button', { name: /SignIn/ });
        fireEvent.change(screen.getByLabelText('Filter elements'), { target: { value: 'menu' } });
        expect(screen.queryByRole('button', { name: /SignIn/ })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Menu/ })).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Filter elements'), { target: { value: 'login' } });
        expect(screen.getByRole('button', { name: /SignIn/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Menu/ })).not.toBeInTheDocument();
    });

    it('creates an element and opens it', async () => {
        renderView();
        await screen.findByRole('button', { name: /SignIn/ });
        mockList.mockResolvedValue([...ELEMENTS, { elementId: 'EL-9', application: 'shop', page: 'Cart', name: 'Checkout', locators: [] }]);
        fireEvent.click(screen.getByRole('button', { name: 'New element' }));
        fireEvent.click(screen.getByRole('button', { name: 'fake create' }));
        expect(await screen.findByTestId('detail')).toHaveTextContent('Cart.Checkout');
        await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
    });

    it('closes the detail after a delete and reloads the list', async () => {
        renderView();
        fireEvent.click(await screen.findByRole('button', { name: /SignIn/ }));
        fireEvent.click(screen.getByRole('button', { name: 'fake delete' }));
        expect(screen.queryByTestId('detail')).not.toBeInTheDocument();
        await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
    });

    it('offers no New element to a viewer', async () => {
        asRole('viewer');
        renderView();
        await screen.findByRole('button', { name: /SignIn/ });
        expect(screen.queryByRole('button', { name: 'New element' })).not.toBeInTheDocument();
    });

    it('explains how elements get here when there are none', async () => {
        mockList.mockResolvedValue([]);
        renderView();
        expect(await screen.findByText(/No elements yet/)).toBeInTheDocument();
        expect(screen.getByText(/recorder/)).toBeInTheDocument();
    });

    it("shows the server's message when the list fails", async () => {
        mockList.mockRejectedValue({ response: { status: 500, data: { error: 'objectRepo is down' } } });
        renderView();
        expect(await screen.findByText('objectRepo is down')).toBeInTheDocument();
    });
});
