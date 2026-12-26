// RC-01/RC-04: saving a reviewed recording with the user's own token:
// elements first, then the dataset columns, then the version.
import { applyRecording, newProgress, RecordingApi, recordedRange } from '../recordingSave';

const recording = (over: Record<string, unknown> = {}) => ({
    spec: {
        spec: 'srckube/v1' as const,
        testCase: 'TC-12',
        application: 'shop',
        steps: [
            { open: { url: '${env.baseUrl}/login' } },
            { fill: { element: 'Login.Email', value: '${data.email}' } },
            { click: { element: 'Login.SignIn' } },
            { expect: { element: 'Home.Banner', visible: true as const } }
        ]
    },
    newElements: [{ page: 'Login', name: 'SignIn', locators: [{ strategy: 'role', value: 'button', name: 'Sign in' }] }],
    samples: [{ column: 'email', value: 'ann@example.com' }],
    notes: [],
    fragile: [],
    ...over
});

function fakeApi(over: Partial<RecordingApi> = {}) {
    const calls: Array<[string, ...unknown[]]> = [];
    const api: RecordingApi = {
        createElement: async (body) => {
            calls.push(['createElement', `${body.page}.${body.name}`]);
            return { elementId: 'EL-1', ...body };
        },
        getDataset: async (id) => {
            calls.push(['getDataset', id]);
            return { _id: id, title: 'Logins', columns: ['user'], rows: [['a'], ['b']] } as any;
        },
        updateDataset: async (id, body) => {
            calls.push(['updateDataset', id, body]);
            return {} as any;
        },
        createDataset: async (body) => {
            calls.push(['createDataset', body]);
            return { _id: 'ds-new' } as any;
        },
        bindDataset: async (id) => {
            calls.push(['bindDataset', id]);
        },
        saveVersion: async (testCaseId, spec, baseVersion) => {
            calls.push(['saveVersion', testCaseId, spec, baseVersion]);
            return { data: { version: baseVersion + 1 } as any, warnings: [] };
        },
        ...over
    };
    return { api, calls };
}

describe('recordedRange', () => {
    it('is where the new steps sit in the merged spec', () => {
        expect(recordedRange(7, 2, 5)).toEqual({ start: 2, end: 4 });
        expect(recordedRange(3, 0, 0)).toEqual({ start: 0, end: 3 });
    });
});

describe('applyRecording', () => {
    it('creates elements, then extends the bound dataset with the sample in every row, then saves the version', async () => {
        const { api, calls } = fakeApi();
        const out = await applyRecording({ testCaseId: 'TC-12', recording: recording(), baseVersion: 2, datasetId: 'ds-1', range: { start: 0, end: 4 }, api });
        expect(calls.map((c) => c[0])).toEqual(['createElement', 'getDataset', 'updateDataset', 'saveVersion']);
        expect(calls[2][2]).toEqual({ title: 'Logins', columns: ['user', 'email'], rows: [['a', 'ann@example.com'], ['b', 'ann@example.com']] });
        expect(calls[3][3]).toBe(2);
        expect(out).toMatchObject({ version: 3, dataset: 'extended', renamed: {} });
    });

    it('creates and binds a one-row dataset when the case has none', async () => {
        const { api, calls } = fakeApi();
        const out = await applyRecording({ testCaseId: 'TC-12', recording: recording(), baseVersion: 0, datasetId: null, range: { start: 0, end: 4 }, api });
        expect(calls.find((c) => c[0] === 'createDataset')![1]).toEqual({ title: 'TC-12 data', columns: ['email'], rows: [['ann@example.com']] });
        expect(calls.find((c) => c[0] === 'bindDataset')![1]).toBe('ds-new');
        expect(out.dataset).toBe('created');
    });

    it('leaves the dataset alone when nothing was turned into data, and when the column already exists', async () => {
        const none = fakeApi();
        await applyRecording({ testCaseId: 'TC-12', recording: recording({ samples: [] }), baseVersion: 0, datasetId: null, range: { start: 0, end: 4 }, api: none.api });
        expect(none.calls.map((c) => c[0])).toEqual(['createElement', 'saveVersion']);
        const known = fakeApi();
        const out = await applyRecording({ testCaseId: 'TC-12', recording: recording({ samples: [{ column: 'user', value: 'x' }] }), baseVersion: 0, datasetId: 'ds-1', range: { start: 0, end: 4 }, api: known.api });
        expect(known.calls.map((c) => c[0])).toEqual(['createElement', 'getDataset', 'saveVersion']);
        expect(out.dataset).toBe('none');
    });

    it('renames an element someone created meanwhile, and only the recorded steps follow it', async () => {
        const taken = new Set(['Login.SignIn', 'Login.SignIn2']);
        const { api, calls } = fakeApi({
            createElement: async (body) => {
                const full = `${body.page}.${body.name}`;
                if (taken.has(full)) throw { response: { status: 409, data: { error: `Element ${full} already exists in shop` } } };
                return { elementId: 'EL-5', ...body };
            }
        });
        const rec = recording();
        rec.spec.steps.unshift({ click: { element: 'Login.SignIn' } } as any);
        const out = await applyRecording({ testCaseId: 'TC-12', recording: rec, baseVersion: 1, datasetId: 'ds-1', range: { start: 1, end: 5 }, api });
        expect(out.renamed).toEqual({ 'Login.SignIn': 'Login.SignIn3' });
        const saved = calls.find((c) => c[0] === 'saveVersion')![2] as any;
        expect(saved.steps[0]).toEqual({ click: { element: 'Login.SignIn' } });
        expect(saved.steps[3]).toEqual({ click: { element: 'Login.SignIn3' } });
    });

    it('a version conflict is reported after the elements and data are in, so a retry only saves the version', async () => {
        const { api } = fakeApi({
            saveVersion: async () => {
                throw { response: { status: 409, data: { error: 'TC-12 was changed by someone else (now version 4); reload it' } } };
            }
        });
        await expect(applyRecording({ testCaseId: 'TC-12', recording: recording(), baseVersion: 3, datasetId: 'ds-1', range: { start: 0, end: 4 }, api })).rejects.toMatchObject({
            stage: 'version',
            status: 409,
            message: 'TC-12 was changed by someone else (now version 4); reload it'
        });
    });

    it('any other element failure stops before the data and the version', async () => {
        const { api, calls } = fakeApi({
            createElement: async () => {
                throw { response: { status: 403, data: { error: 'forbidden' } } };
            }
        });
        await expect(applyRecording({ testCaseId: 'TC-12', recording: recording(), baseVersion: 3, datasetId: 'ds-1', range: { start: 0, end: 4 }, api })).rejects.toMatchObject({ stage: 'elements', message: 'forbidden' });
        expect(calls.some((c) => c[0] === 'saveVersion')).toBe(false);
    });

    it('with progress from a failed attempt, skips elements and data already saved and keeps their names (review I4)', async () => {
        const { api, calls } = fakeApi();
        const progress = newProgress();
        progress.elements['Login.SignIn'] = 'Login.SignIn2';
        progress.datasetDone = true;
        const out = await applyRecording({ testCaseId: 'TC-12', recording: recording(), baseVersion: 2, datasetId: 'ds-1', range: { start: 0, end: 4 }, api, progress });
        expect(calls.map((c) => c[0])).toEqual(['saveVersion']);
        expect((calls[0][2] as any).steps[2]).toEqual({ click: { element: 'Login.SignIn2' } });
        expect(out.renamed).toEqual({ 'Login.SignIn': 'Login.SignIn2' });
    });

    it('a bound dataset with no rows gets one, so the recorded value is kept (review #9)', async () => {
        const { api, calls } = fakeApi({ getDataset: async (id) => ({ _id: id, title: 'Empty', columns: ['user'], rows: [] }) as any });
        await applyRecording({ testCaseId: 'TC-12', recording: recording(), baseVersion: 0, datasetId: 'ds-1', range: { start: 0, end: 4 }, api });
        expect(calls.find((c) => c[0] === 'updateDataset')![2]).toMatchObject({ columns: ['user', 'email'], rows: [['', 'ann@example.com']] });
    });
});
