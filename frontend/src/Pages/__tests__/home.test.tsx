import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Home from '../home';
import { claimInvites, getProjects } from '../../api/projectApi';
import { setLastProjectId } from '../../lastProject';

// Same api/axios mock acceptInvite.test.tsx uses: keycloak-js is ESM-only.
jest.mock('../../api/axios', () => ({
    __esModule: true,
    default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() }
}));
jest.mock('../../keycloak', () => ({
    __esModule: true,
    default: { tokenParsed: { sub: 'me' } }
}));
jest.mock('../../api/projectApi', () => {
    const actual = jest.requireActual('../../api/projectApi');
    return { ...actual, claimInvites: jest.fn(), getProjects: jest.fn() };
});

const mockClaim = claimInvites as jest.Mock;
const mockProjects = getProjects as jest.Mock;

const project = (id: number, members: string[]) => ({
    _id: `p${id}`,
    id,
    name: `P${id}`,
    members: members.map((userId) => ({ userId, role: 'admin' }))
});

function Where() {
    const l = useLocation();
    return <div data-testid="where">{l.pathname + l.search}</div>;
}

function renderHome(url = '/') {
    return render(
        <MemoryRouter initialEntries={[url]}>
            <Routes>
                <Route path="/" element={<Home />} />
                <Route path="*" element={<Where />} />
            </Routes>
        </MemoryRouter>
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    mockClaim.mockResolvedValue([]);
});

describe('Home resolver', () => {
    it('no member projects → /welcome', async () => {
        mockProjects.mockResolvedValue([project(3, ['someone-else'])]);
        renderHome();
        expect(await screen.findByTestId('where')).toHaveTextContent('/welcome');
    });

    it('one member project → /projects/7/dashboard', async () => {
        mockProjects.mockResolvedValue([project(7, ['me']), project(2, ['other'])]);
        renderHome();
        expect(await screen.findByTestId('where')).toHaveTextContent('/projects/7/dashboard');
    });

    it('last-used project 9 is a member project → /projects/9/dashboard', async () => {
        setLastProjectId(9);
        mockProjects.mockResolvedValue([project(4, ['me']), project(9, ['me'])]);
        renderHome();
        expect(await screen.findByTestId('where')).toHaveTextContent('/projects/9/dashboard');
    });

    it('last-used project the user left → falls back to lowest member id', async () => {
        setLastProjectId(9);
        mockProjects.mockResolvedValue([project(9, ['other']), project(6, ['me']), project(4, ['me'])]);
        renderHome();
        expect(await screen.findByTestId('where')).toHaveTextContent('/projects/4/dashboard');
    });

    it('claim rejects → still routes by getProjects', async () => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        mockClaim.mockRejectedValue(new Error('boom'));
        mockProjects.mockResolvedValue([project(5, ['me'])]);
        renderHome();
        expect(await screen.findByTestId('where')).toHaveTextContent('/projects/5/dashboard');
        spy.mockRestore();
    });

    it('calls claimInvites before getProjects', async () => {
        mockProjects.mockResolvedValue([project(5, ['me'])]);
        renderHome();
        await screen.findByTestId('where');
        expect(mockClaim.mock.invocationCallOrder[0]).toBeLessThan(mockProjects.mock.invocationCallOrder[0]);
        expect(mockClaim).toHaveBeenCalledTimes(1);
        expect(mockProjects).toHaveBeenCalledTimes(1);
    });

    it('?next=/settings/members is preserved', async () => {
        mockProjects.mockResolvedValue([project(5, ['me'])]);
        renderHome('/?next=%2Fsettings%2Fmembers');
        expect(await screen.findByTestId('where')).toHaveTextContent('/projects/5/settings/members');
    });

    it('forwards the original query string after next', async () => {
        mockProjects.mockResolvedValue([project(5, ['me'])]);
        renderHome('/?next=%2Fdashboard&status=open');
        await waitFor(() =>
            expect(screen.getByTestId('where')).toHaveTextContent('/projects/5/dashboard?status=open')
        );
    });
});
