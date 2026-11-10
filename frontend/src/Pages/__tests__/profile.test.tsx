import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Profile from '../profile';
import { getMe, updateMe } from '../../api/userApi';
import keycloak from '../../keycloak';

// keycloak-js is ESM-only under Jest; mock the axios client and the keycloak
// singleton, and the layout (it pulls in the navbar and its own API calls).
jest.mock('../../api/axios', () => ({
    __esModule: true,
    default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() }
}));
jest.mock('../../keycloak', () => ({
    __esModule: true,
    default: { updateToken: jest.fn(), createAccountUrl: jest.fn(() => 'https://kc/account') }
}));
jest.mock('../../api/userApi');
jest.mock('../../Components/Layout/MainLayout', () => ({
    __esModule: true,
    default: ({ children }: any) => <div>{children}</div>
}));

const mockGet = getMe as jest.Mock;
const mockUpdate = updateMe as jest.Mock;
const mockUpdateToken = (keycloak as any).updateToken as jest.Mock;

const ME = {
    id: 'u1', username: 'ada', email: 'ada@example.com', emailVerified: true,
    firstName: 'Ada', lastName: 'Lovelace',
    organizations: [{ _id: 'o1', name: 'Analytical', key: 'AN', role: 'org_admin' }],
    projects: [
        { id: 7, _id: 7, name: 'Engine', key: 'ENG', organizationId: 'o1', role: 'manager' },
        { id: 9, _id: 9, name: 'Orphan', key: 'ORP', organizationId: 'gone', role: 'viewer' }
    ]
};

const renderPage = () => render(<MemoryRouter><Profile /></MemoryRouter>);

beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateToken.mockResolvedValue(true);
    // CRA's resetMocks wipes the factory implementation before each test.
    ((keycloak as any).createAccountUrl as jest.Mock).mockReturnValue('https://kc/account');
});

describe('Profile', () => {
    it('renders the name, email and project roles from getMe', async () => {
        mockGet.mockResolvedValue(ME);
        renderPage();
        expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
        expect(screen.getAllByText('ada@example.com').length).toBeGreaterThan(0);
        expect(screen.queryByText('Full Name')).not.toBeInTheDocument();
        expect(screen.getByText('Owner')).toBeInTheDocument();
        expect(screen.getByText('Manager')).toBeInTheDocument();
        expect(screen.getByText('Viewer')).toBeInTheDocument();
        expect(screen.getByText('Other projects')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Engine/ })).toHaveAttribute('href', '/projects/7/dashboard');
        expect(screen.getByRole('link', { name: /change password/i })).toHaveAttribute('href', 'https://kc/account');
    });

    it('email field is read-only', async () => {
        mockGet.mockResolvedValue(ME);
        renderPage();
        const email = await screen.findByLabelText(/^Email/);
        expect(email).toHaveAttribute('readonly');
        expect(screen.getByText('Used to match project invitations')).toBeInTheDocument();
    });

    it('Save is disabled until a name changes; saving calls updateMe with trimmed values and shows a success message', async () => {
        mockGet.mockResolvedValue(ME);
        mockUpdate.mockResolvedValue({ ...ME, firstName: 'Augusta' });
        renderPage();
        const first = await screen.findByLabelText(/First name/);
        const save = screen.getByRole('button', { name: 'Save' });
        expect(save).toBeDisabled();
        fireEvent.change(first, { target: { value: '  Augusta  ' } });
        expect(save).toBeEnabled();
        fireEvent.click(save);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({ firstName: 'Augusta', lastName: 'Lovelace' }));
        expect(await screen.findByText('Profile updated')).toBeInTheDocument();
        expect(mockUpdateToken).toHaveBeenCalledWith(-1);
    });

    it('blocks Save while a required name is empty', async () => {
        mockGet.mockResolvedValue(ME);
        renderPage();
        const last = await screen.findByLabelText(/Last name/);
        fireEvent.change(last, { target: { value: '   ' } });
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        expect(screen.getByText('Last name is required')).toBeInTheDocument();
    });

    it('shows an error Alert when updateMe rejects', async () => {
        mockGet.mockResolvedValue(ME);
        mockUpdate.mockRejectedValue({ response: { data: { error: 'lastName too long' } } });
        renderPage();
        const first = await screen.findByLabelText(/First name/);
        fireEvent.change(first, { target: { value: 'Bob' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText('lastName too long')).toBeInTheDocument();
        expect(mockUpdateToken).not.toHaveBeenCalled();
    });

    it('shows a Retry when the load fails', async () => {
        mockGet.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(ME);
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
        expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    });
});
