import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { RecordPanel } from '../RecordPanel';
import * as api from '../../../api/automationApi';
import { getEnvironments } from '../../../api/releaseApi';

jest.mock('../../../api/automationApi', () => ({ ...jest.requireActual('../../../api/automationApi'), listRunners: jest.fn(), startRecording: jest.fn(), getRecording: jest.fn() }));
jest.mock('../../../keycloak', () => ({ __esModule: true, default: { tokenParsed: { sub: 'me' } } }));
jest.mock('../../../api/releaseApi', () => ({ getEnvironments: jest.fn() }));
jest.mock('../../../api/datasetApi', () => ({ getDataset: jest.fn(), updateDataset: jest.fn(), createDataset: jest.fn() }));

const spec = { spec: 'srckube/v1' as const, testCase: 'TC-12', application: 'shop', steps: [{ open: { url: 'https://shop.test' } }] };

it('the Record panel has no axe violations in setup and in review', async () => {
    (api.listRunners as jest.Mock).mockResolvedValue([{ runnerId: 'RNR-1', name: 'Laptop', kind: 'local', createdBy: 'me', status: 'online', lastSeenAt: new Date().toISOString() }]);
    (getEnvironments as jest.Mock).mockResolvedValue([{ _id: 'a'.repeat(24), id: 1, name: 'Staging', projectId: 1, url: 'https://staging.test' }]);
    (api.startRecording as jest.Mock).mockResolvedValue({ jobId: 'JOB-1', status: 'queued', steps: [] });
    (api.getRecording as jest.Mock).mockResolvedValue({
        jobId: 'JOB-1',
        kind: 'record',
        status: 'passed',
        steps: [],
        record: { application: 'shop', url: 'https://staging.test', insertAfter: 1, baseVersion: 1 },
        recording: { spec: { ...spec, steps: [...spec.steps, { click: { element: 'Cart.Go' } }] }, newElements: [{ page: 'Cart', name: 'Go', locators: [{ strategy: 'testId', value: 'go' }] }], samples: [{ column: 'qty', value: '2' }], notes: [], fragile: [] }
    });
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <RecordPanel open testCaseId="TC-12" latest={{ version: 1, spec }} datasetId={null} onBindDataset={jest.fn()} onSaved={jest.fn()} onClose={jest.fn()} pollMs={20} />
        </QueryClientProvider>
    );
    await screen.findByRole('option', { name: 'Laptop' });
    expect(await axe(document.body)).toHaveNoViolations();
    fireEvent.change(screen.getByLabelText('Record on'), { target: { value: 'RNR-1' } });
    fireEvent.change(screen.getByLabelText('Open on'), { target: { value: 'a'.repeat(24) } });
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    await screen.findByRole('button', { name: 'Save as version 2' });
    expect(await axe(document.body)).toHaveNoViolations();
});
