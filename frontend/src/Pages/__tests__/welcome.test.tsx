import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Welcome from '../welcome';
import { createOrganization, createProject, getOrganizations } from '../../api/projectApi';
import { seedSampleProject } from '../../api/sampleProjectApi';

jest.mock('../../api/axios', () => ({
    __esModule: true,
    default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() }
}));
jest.mock('../../keycloak', () => ({
    __esModule: true,
    default: { tokenParsed: { sub: 'u1', given_name: 'Ada' } }
}));
jest.mock('../../api/projectApi', () => ({
    getOrganizations: jest.fn(),
    createOrganization: jest.fn(),
    createProject: jest.fn()
}));
jest.mock('../../api/sampleProjectApi', () => ({
    seedSampleProject: jest.fn()
}));

const mockGetOrgs = getOrganizations as jest.Mock;
const mockCreateOrg = createOrganization as jest.Mock;
const mockCreateProject = createProject as jest.Mock;
const mockSeed = seedSampleProject as jest.Mock;

function Where() {
    return <div data-testid="where">{useLocation().pathname}</div>;
}
function renderPage() {
    return render(
        <MemoryRouter initialEntries={['/welcome']}>
            <Routes>
                <Route path="/welcome" element={<Welcome />} />
                <Route path="*" element={<Where />} />
            </Routes>
        </MemoryRouter>
    );
}

beforeEach(() => {
    jest.resetAllMocks();
    mockGetOrgs.mockResolvedValue([]);
    mockCreateOrg.mockResolvedValue({ _id: 'o1', name: "Ada's workspace", key: 'ada-s-workspace' });
    mockCreateProject.mockResolvedValue({ _id: 'p1', id: 7 });
    mockSeed.mockResolvedValue({});
});

async function fillProject(name = 'Mobile Banking App') {
    await userEvent.type(await screen.findByLabelText(/project name/i), name);
}
// The button stays disabled until getOrganizations settles, so a fast typist
// cannot create a second org before the reuse check has run.
const submit = async () => {
    const btn = screen.getByRole('button', { name: /create workspace/i });
    await waitFor(() => expect(btn).toBeEnabled());
    await userEvent.click(btn);
};

describe('Welcome', () => {
    it('creates org then project and navigates to its dashboard', async () => {
        renderPage();
        expect(screen.getByRole('heading', { name: 'Set up your workspace' })).toBeInTheDocument();
        expect(await screen.findByLabelText(/workspace name/i)).toHaveValue("Ada's workspace");
        await fillProject();
        expect(screen.getByText('Key: MBA')).toBeInTheDocument();
        await submit();
        await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/7/dashboard'));
        expect(mockCreateOrg).toHaveBeenCalledWith({ name: "Ada's workspace", key: 'ada-s-workspace' });
        expect(mockCreateProject).toHaveBeenCalledWith({
            name: 'Mobile Banking App',
            key: 'MBA',
            organizationId: 'o1'
        });
        expect(mockSeed).not.toHaveBeenCalled();
    });

    it('reuses an existing org_admin org and hides the workspace field', async () => {
        mockGetOrgs.mockResolvedValue([
            { _id: 'm1', name: 'Member only', key: 'm', members: [{ userId: 'u1', role: 'org_member' }] },
            { _id: 'o9', name: 'Mine', key: 'mine', members: [{ userId: 'u1', role: 'org_admin' }] }
        ]);
        renderPage();
        await fillProject('Apollo');
        await waitFor(() => expect(screen.queryByLabelText(/workspace name/i)).not.toBeInTheDocument());
        await submit();
        await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/7/dashboard'));
        expect(mockCreateOrg).not.toHaveBeenCalled();
        expect(mockCreateProject).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'o9' }));
    });

    it('does not reuse an org where the user is only org_member', async () => {
        mockGetOrgs.mockResolvedValue([
            { _id: 'm1', name: 'Member only', key: 'm', members: [{ userId: 'u1', role: 'org_member' }] }
        ]);
        renderPage();
        expect(await screen.findByLabelText(/workspace name/i)).toBeInTheDocument();
    });

    it('retries once with a suffixed key on duplicate org key', async () => {
        const dup = { response: { status: 400, data: { error: 'Duplicate field value entered' } } };
        mockCreateOrg.mockRejectedValueOnce(dup);
        renderPage();
        await fillProject();
        await submit();
        await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/7/dashboard'));
        expect(mockCreateOrg).toHaveBeenCalledTimes(2);
        expect(mockCreateOrg.mock.calls[1][0].key).toMatch(/^ada-s-workspace-[a-z0-9]{4}$/);
    });

    it('shows the error when the retry also fails', async () => {
        const dup = { response: { status: 400, data: { error: 'Duplicate field value entered' } } };
        mockCreateOrg.mockRejectedValue(dup);
        renderPage();
        await fillProject();
        await submit();
        expect(await screen.findByRole('alert')).toHaveTextContent('Duplicate field value entered');
        expect(mockCreateOrg).toHaveBeenCalledTimes(2);
    });

    it('seeds the sample project only when the box is checked', async () => {
        renderPage();
        await fillProject();
        await userEvent.click(screen.getByLabelText(/add sample data/i));
        await submit();
        await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/7/dashboard'));
        expect(mockSeed).toHaveBeenCalledWith(7, expect.any(Function));
    });

    it('shows the server error and stays on the page when createProject fails', async () => {
        mockCreateProject.mockRejectedValueOnce({ response: { data: { error: 'Project key taken' } } });
        renderPage();
        await fillProject();
        await submit();
        expect(await screen.findByRole('alert')).toHaveTextContent('Project key taken');
        expect(screen.getByRole('heading', { name: 'Set up your workspace' })).toBeInTheDocument();
        // Resubmit reuses the org created on the first attempt.
        await submit();
        await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/7/dashboard'));
        expect(mockCreateOrg).toHaveBeenCalledTimes(1);
        expect(mockCreateProject).toHaveBeenCalledTimes(2);
        expect(mockCreateProject).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: 'o1' }));
    });

    it('normalises a hand-edited org key before submitting', async () => {
        renderPage();
        await fillProject();
        await userEvent.click(screen.getByRole('button', { name: 'Edit workspace key' }));
        const input = screen.getByTestId('org-key');
        await userEvent.clear(input);
        await userEvent.type(input, 'My Org!');
        expect(input).toHaveValue('my-org-');
        await submit();
        await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/7/dashboard'));
        expect(mockCreateOrg).toHaveBeenCalledWith(expect.objectContaining({ key: 'my-org' }));
    });

    it('uppercases and strips a hand-edited project key', async () => {
        renderPage();
        await fillProject();
        await userEvent.click(screen.getByRole('button', { name: 'Edit project key' }));
        const input = screen.getByTestId('project-key');
        await userEvent.clear(input);
        await userEvent.type(input, 'ab-cd!');
        await submit();
        await waitFor(() => expect(mockCreateProject).toHaveBeenCalledWith(expect.objectContaining({ key: 'ABCD' })));
    });

    it('disables submit when a key is cleared', async () => {
        renderPage();
        await fillProject();
        await waitFor(() => expect(screen.getByRole('button', { name: /create workspace/i })).toBeEnabled());
        await userEvent.click(screen.getByRole('button', { name: 'Edit workspace key' }));
        await userEvent.clear(screen.getByTestId('org-key'));
        expect(screen.getByRole('button', { name: /create workspace/i })).toBeDisabled();
        await userEvent.type(screen.getByTestId('org-key'), 'ok');
        expect(screen.getByRole('button', { name: /create workspace/i })).toBeEnabled();
        await userEvent.click(screen.getByRole('button', { name: 'Edit project key' }));
        await userEvent.clear(screen.getByTestId('project-key'));
        await userEvent.type(screen.getByTestId('project-key'), 'X');
        expect(screen.getByRole('button', { name: /create workspace/i })).toBeDisabled();
    });

    it('ties the key hint to the name field', async () => {
        renderPage();
        expect(await screen.findByLabelText(/workspace name/i)).toHaveAccessibleDescription(/Key: ada-s-workspace/);
    });

    it('when seeding fails, stays put and a resubmit retries only the seed', async () => {
        mockSeed.mockRejectedValueOnce(new Error('Sample data failed while creating requirements: boom'));
        renderPage();
        await fillProject();
        await userEvent.click(screen.getByLabelText(/add sample data/i));
        await submit();
        expect(await screen.findByRole('alert')).toHaveTextContent('Sample data failed while creating requirements: boom');
        expect(screen.getByRole('heading', { name: 'Set up your workspace' })).toBeInTheDocument();
        await submit();
        await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/7/dashboard'));
        expect(mockCreateOrg).toHaveBeenCalledTimes(1);
        expect(mockCreateProject).toHaveBeenCalledTimes(1);
        expect(mockSeed).toHaveBeenCalledTimes(2);
    });
});
