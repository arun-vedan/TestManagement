import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import { axe } from 'jest-axe';
import theme from '../../../Theme/theme';
import { ObjectRepositoryView } from '../ObjectRepositoryView';
import * as api from '../../../api/automationApi';
import { Action } from '../../../permissions';

// The real screen, detail pane and locator editor (only the network is mocked).
jest.mock('../../../api/automationApi', () => ({
    ...jest.requireActual('../../../api/automationApi'),
    listElements: jest.fn(),
    getUsageCounts: jest.fn(),
    getElementUsage: jest.fn()
}));
jest.mock('../../../Hooks/usePermissions', () => ({
    usePermissions: () => ({ role: 'manager', isLoading: false, isError: false, can: (a: Action) => jest.requireActual('../../../permissions').roleCan('manager', a) })
}));

it('the object repository has no axe violations with an element open', async () => {
    (api.listElements as jest.Mock).mockResolvedValue([
        { elementId: 'EL-1', application: 'shop', page: 'Login', name: 'SignIn', locators: [{ strategy: 'role', value: 'button', name: 'Sign in' }, { strategy: 'css', value: '#s' }] }
    ]);
    (api.getUsageCounts as jest.Mock).mockResolvedValue([{ element: 'Login.SignIn', tests: 1 }]);
    (api.getElementUsage as jest.Mock).mockResolvedValue([{ testCaseId: 'TC-12', version: 2, steps: [{ index: 1, step: { click: { element: 'Login.SignIn' } } }] }]);
    const { container } = render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ThemeProvider theme={theme}>
                <ObjectRepositoryView />
            </ThemeProvider>
        </QueryClientProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: /SignIn/ }));
    await screen.findByText('Used by 1 test');
    expect(await axe(container)).toHaveNoViolations();
});
