import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import { axe } from 'jest-axe';
import theme from '../../../Theme/theme';
import { StepEditorDialog } from '../StepEditorDialog';
import { listElements } from '../../../api/automationApi';

jest.mock('../../../api/automationApi', () => ({ ...jest.requireActual('../../../api/automationApi'), listElements: jest.fn(), saveVersion: jest.fn() }));

it('the editor has no axe violations once its steps have rendered', async () => {
    (listElements as jest.Mock).mockResolvedValue([{ elementId: 'EL-1', application: 'shop', page: 'Login', name: 'Email', locators: [] }]);
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ThemeProvider theme={theme}>
                <StepEditorDialog
                    open
                    testCaseId="TC-12"
                    initialSpec={{
                        spec: 'srckube/v1',
                        testCase: 'TC-12',
                        application: 'shop',
                        steps: [
                            { open: { url: 'https://shop.test' } },
                            { fill: { element: 'Login.Email', value: 'a' } },
                            { press: { element: 'Login.Email', key: 'Enter' } },
                            { expect: { element: 'Login.Email', contains: 'x' } },
                            { apiRequest: { method: 'GET', url: '/x' } }
                        ]
                    }}
                    baseVersion={1}
                    environment={null}
                    onClose={jest.fn()}
                    onSaved={jest.fn()}
                    onReload={jest.fn()}
                />
            </ThemeProvider>
        </QueryClientProvider>
    );
    // Prove the real controls mounted before running axe.
    expect(screen.getAllByRole('group', { name: /^Step \d+$/ })).toHaveLength(5);
    await waitFor(() => expect(listElements).toHaveBeenCalled());
    expect(await axe(document.body)).toHaveNoViolations();
});
