import { Element, Locator, TestVersion, errorMessage, errorStatus } from '../api/automationApi';
import type { Dataset, DatasetPayload } from '../api/datasetApi';
import { AutomationSpec, Step, setStepElement, stepElement } from './spec';

// RC-01 / RC-04: saving a reviewed recording, with the user's own token.
// In order: the new elements (a name taken meanwhile gets the next free
// number, and the recorded steps follow it), the data columns (into the bound
// dataset, or a new one bound to the case), then the version against the
// version the recording started from. A failure says which stage it reached.

export interface RecordedElement { page: string; name: string; locators: Locator[] }
export interface Recording {
    spec: AutomationSpec;
    newElements: RecordedElement[];
    samples: Array<{ column: string; value: string }>;
    notes: string[];
    fragile: string[];
}

export interface RecordingApi {
    createElement(body: { application: string; page: string; name: string; locators: Locator[] }): Promise<Element>;
    getDataset(id: string): Promise<Dataset>;
    updateDataset(id: string, body: DatasetPayload): Promise<Dataset>;
    createDataset(body: DatasetPayload): Promise<Dataset>;
    bindDataset(datasetId: string): Promise<void>;
    saveVersion(testCaseId: string, spec: AutomationSpec, baseVersion: number): Promise<{ data: TestVersion; warnings: string[] }>;
}

export class RecordingSaveError extends Error {
    constructor(readonly stage: 'elements' | 'dataset' | 'version', readonly status: number | undefined, message: string) {
        super(message);
    }
}

/** Where the recorded steps sit in the merged spec. */
export function recordedRange(mergedLength: number, insertAfter: number, originalLength: number): { start: number; end: number } {
    return { start: insertAfter, end: insertAfter + (mergedLength - originalLength) };
}

const withoutNumber = (name: string) => name.replace(/\d+$/, '');

/** What an earlier, failed save already did, so a retry does not do it twice (review I4). */
export interface SaveProgress {
    /** "Page.Name" as recorded → "Page.Name" as created. */
    elements: Record<string, string>;
    datasetDone: boolean;
}

export const newProgress = (): SaveProgress => ({ elements: {}, datasetDone: false });

export async function applyRecording(o: {
    testCaseId: string;
    /** The job's application: the saved spec always names it, and this test case (review #6). */
    application?: string;
    progress?: SaveProgress;
    recording: Recording;
    baseVersion: number;
    datasetId: string | null | undefined;
    range: { start: number; end: number };
    api: RecordingApi;
}): Promise<{ version: number; saved: TestVersion; warnings: string[]; renamed: Record<string, string>; dataset: 'created' | 'extended' | 'none' }> {
    const { recording, api } = o;
    const progress = o.progress ?? newProgress();
    const application = o.application ?? recording.spec.application;
    const steps: Step[] = recording.spec.steps.map((s) => JSON.parse(JSON.stringify(s)) as Step);
    const renamed: Record<string, string> = {};
    const claimed = new Set(recording.newElements.map((e) => `${e.page}.${e.name}`));

    for (const element of recording.newElements) {
        const recordedName = `${element.page}.${element.name}`;
        let name = element.name;
        const already = progress.elements[recordedName];
        if (already) name = already.slice(element.page.length + 1);
        else for (let n = 2; ; n += 1) {
            try {
                await api.createElement({ application, page: element.page, name, locators: element.locators });
                break;
            } catch (err) {
                if (errorStatus(err) !== 409 || n > 50) throw new RecordingSaveError('elements', errorStatus(err), errorMessage(err));
                do {
                    name = `${withoutNumber(element.name)}${n}`;
                    if (claimed.has(`${element.page}.${name}`)) n += 1;
                } while (claimed.has(`${element.page}.${name}`));
                claimed.add(`${element.page}.${name}`);
            }
        }
        progress.elements[recordedName] = `${element.page}.${name}`;
        if (name !== element.name) {
            const from = `${element.page}.${element.name}`;
            const to = `${element.page}.${name}`;
            renamed[from] = to;
            for (let i = o.range.start; i < o.range.end && i < steps.length; i += 1) {
                if (stepElement(steps[i]) === from) steps[i] = setStepElement(steps[i], to);
            }
        }
    }

    let dataset: 'created' | 'extended' | 'none' = 'none';
    const samples = new Map<string, string>();
    for (const s of recording.samples) samples.set(s.column, s.value);
    if (samples.size > 0 && !progress.datasetDone) {
        try {
            if (o.datasetId) {
                const current = await api.getDataset(o.datasetId);
                const missing = Array.from(samples.keys()).filter((c) => !current.columns.includes(c));
                if (missing.length > 0) {
                    await api.updateDataset(o.datasetId, {
                        title: current.title,
                        ...(current.description !== undefined ? { description: current.description } : {}),
                        columns: [...current.columns, ...missing],
                        // A dataset with no rows gets one, so the recorded values are kept (review #9).
                        rows: (current.rows.length > 0 ? current.rows : [current.columns.map(() => '')]).map((row) => [...row, ...missing.map((c) => samples.get(c) ?? '')])
                    });
                    dataset = 'extended';
                }
            } else {
                const columns = Array.from(samples.keys());
                const created = await api.createDataset({ title: `${o.testCaseId} data`, columns, rows: [columns.map((c) => samples.get(c) ?? '')] });
                await api.bindDataset(created._id);
                dataset = 'created';
            }
            progress.datasetDone = true;
        } catch (err) {
            throw new RecordingSaveError('dataset', errorStatus(err), errorMessage(err));
        }
    }

    try {
        const { data, warnings } = await api.saveVersion(o.testCaseId, { ...recording.spec, testCase: o.testCaseId, application, steps }, o.baseVersion);
        return { version: data.version, saved: data, warnings, renamed, dataset };
    } catch (err) {
        throw new RecordingSaveError('version', errorStatus(err), errorMessage(err));
    }
}
