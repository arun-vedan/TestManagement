import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import { axe } from 'jest-axe';
import theme from '../../../Theme/theme';
import { AutomationTab } from '../AutomationTab';
import * as api from '../../../api/automationApi';
import { getEnvironments } from '../../../api/releaseApi';
import { Action } from '../../../permissions';

// The real tab, run panel and results list (only the network is mocked).
jest.mock('../../../api/automationApi', () => ({
    ...jest.requireActual('../../../api/automationApi'),
    listVersions: jest.fn(),
    getVersion: jest.fn(),
    listRunners: jest.fn(),
    listRunEnvironments: jest.fn(),
    getAutomationResults: jest.fn()
}));
jest.mock('../../../api/releaseApi', () => ({ getEnvironments: jest.fn() }));
jest.mock('../../../Hooks/usePermissions', () => ({
    usePermissions: () => ({ role: 'contributor', isLoading: false, isError: false, can: (a: Action) => jest.requireActual('../../../permissions').roleCan('contributor', a) })
}));

it('the Automation tab has no axe violations once its version, run panel and results have rendered', async () => {
    const spec = { spec: 'srckube/v1', testCase: 'TC-12', application: 'shop', steps: [{ open: { url: 'https://shop.test' } }, { expect: { element: 'Home.Banner', visible: true } }] };
    (api.listVersions as jest.Mock).mockResolvedValue([{ testCaseId: 'TC-12', version: 2, application: 'shop', createdBy: 'asha' }]);
    (api.getVersion as jest.Mock).mockResolvedValue({ testCaseId: 'TC-12', version: 2, application: 'shop', spec });
    (api.listRunners as jest.Mock).mockResolvedValue([]);
    (api.listRunEnvironments as jest.Mock).mockResolvedValue([]);
    (getEnvironments as jest.Mock).mockResolvedValue([{ _id: 'a'.repeat(24), id: 1, name: 'Staging', projectId: 1 }]);
    (api.getAutomationResults as jest.Mock).mockResolvedValue([
        { runId: 'r', runName: 'Run-3', testCaseId: 'TC-12', status: 'Pass', automationJobId: 'JOB-1', automationVersion: 2, automationSteps: [{ index: 0, keyword: 'open', status: 'passed' }] }
    ]);
    const { container } = render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ThemeProvider theme={theme}>
                <AutomationTab testCaseId="TC-12" />
            </ThemeProvider>
        </QueryClientProvider>
    );
    expect(await screen.findByRole('list', { name: 'Steps of version 2' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Run' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Run-3/ })).toBeInTheDocument();
    // The repo's convention (AddDeleteTableRows.a11y.test.tsx): axe the
    // component's container; the page-level landmark rule belongs to the app shell.
    expect(await axe(container)).toHaveNoViolations();
});
