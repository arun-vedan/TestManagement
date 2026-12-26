import { useCallback, useState } from 'react';
import { Alert, Box, Button, Divider, ListItemText, MenuItem, Stack, TextField, Typography } from '@mui/material';
import EditIcon from '@mui/icons-material/Edit';
import RestoreIcon from '@mui/icons-material/Restore';
import AddIcon from '@mui/icons-material/Add';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Job, TestVersion, errorMessage, getVersion, listGroups, listRunners, listVersions } from '../../api/automationApi';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import { RecordPanel } from './RecordPanel';
import { getDataset } from '../../api/datasetApi';
import { getCurrentProjectId } from '../../currentProject';
import { usePermissions } from '../../Hooks/usePermissions';
import { AutomationSpec, describeStep } from '../../automation/spec';
import { LintEnvironment } from '../../automation/lint';
import { StepEditorDialog } from './StepEditorDialog';
import { RunPanel } from './RunPanel';
import { AutomationResults } from './AutomationResults';
import { useUserDirectory } from '../../workbench/detail/AssigneeSelect';

// AD-01/AD-11: the Automation tab on a saved test case. Reading and running
// happen here; editing happens in the full-screen StepEditorDialog (the
// approach the owner chose on 2026-12-25). Controls follow the shared role
// table: author_automation edits, run_automation runs, run_protected_environments
// unlocks protected environments in the run panel.

export interface AutomationTabProps {
    testCaseId: string;
    /** RC-04: the test case's bound dataset (testRepo _id), where recorded data columns go. */
    datasetId?: string | null;
    /** RC-04: binds a new dataset to the test case through the test case's own save. */
    onBindDataset?: (datasetId: string) => Promise<void>;
}

const noBinding = async () => {
    throw new Error('This test case cannot take a dataset from here; bind one on its Steps tab first');
};

interface EditorState {
    spec: AutomationSpec | null;
    baseVersion: number;
}

export function AutomationTab({ testCaseId, datasetId, onBindDataset = noBinding }: AutomationTabProps): JSX.Element {
    const queryClient = useQueryClient();
    const { can } = usePermissions();
    const canAuthor = can('author_automation');
    const directory = useUserDirectory();
    const nameOf = (id?: string) => (id ? directory.data?.find((u) => u.id === id)?.username ?? id : undefined);

    const [selected, setSelected] = useState<number | null>(null);
    const [editor, setEditor] = useState<EditorState | null>(null);
    const [saved, setSaved] = useState<{ version: number; warnings: string[] } | null>(null);
    const [environment, setEnvironment] = useState<LintEnvironment | null>(null);
    const [awaitJobId, setAwaitJobId] = useState<string | null>(null);
    const [recording, setRecording] = useState(false);

    // RC-01: Record needs the orchestrator; where it is absent (production
    // before it deploys) the button is hidden, as Run is.
    const runnersQuery = useQuery({ queryKey: ['automation', getCurrentProjectId(), 'runners'], queryFn: listRunners, staleTime: 15_000 });
    const canRecord = canAuthor && runnersQuery.isSuccess;
    // AD-05: group titles, so a "Use group" step reads by its shared step's name.
    const groupsQuery = useQuery({ queryKey: ['automation', getCurrentProjectId(), 'groups'], queryFn: listGroups, staleTime: 30_000 });
    const groupTitles = Object.fromEntries((groupsQuery.data ?? []).filter((g) => g.title).map((g) => [g.sharedStepId, g.title as string]));
    // AD-04: the bound dataset's columns, offered in the editor as ${data.x}.
    const datasetQuery = useQuery({ queryKey: ['automation', getCurrentProjectId(), 'dataset', datasetId], queryFn: () => getDataset(datasetId as string), enabled: Boolean(datasetId) });

    const versionsQuery = useQuery({ queryKey: ['automation', 'versions', testCaseId], queryFn: () => listVersions(testCaseId) });
    const versions = versionsQuery.data ?? [];
    const latest = versions.length ? versions[0].version : 0;
    const shown = selected ?? latest;

    const versionQuery = useQuery({
        queryKey: ['automation', 'version', testCaseId, shown],
        queryFn: () => getVersion(testCaseId, shown),
        enabled: shown > 0
    });
    const current: TestVersion | undefined = versionQuery.data;

    const [reloadError, setReloadError] = useState<string | null>(null);
    // Only a job that ran records a result; waiting on one cancelled in the queue is pointless.
    const onFinished = useCallback((job: Job) => {
        if (job.startedAt) setAwaitJobId(job.jobId);
    }, []);

    const onSaved = (version: TestVersion, warnings: string[]) => {
        setEditor(null);
        setSaved({ version: version.version, warnings });
        setSelected(null);
        queryClient.invalidateQueries({ queryKey: ['automation', 'versions', testCaseId] });
    };

    const reload = async () => {
        setReloadError(null);
        try {
            // Read directly, not through the tab's versions query: a failure here
            // must not swap the whole tab (and the open editor) for an error.
            const fresh = await listVersions(testCaseId);
            queryClient.setQueryData(['automation', 'versions', testCaseId], fresh);
            const top = fresh.length ? fresh[0].version : 0;
            const latestSpec = top ? (await getVersion(testCaseId, top)).spec : null;
            setSelected(null);
            setEditor({ spec: latestSpec, baseVersion: top });
        } catch (err) {
            setReloadError(`Reload failed: ${errorMessage(err)}`);
        }
    };

    if (versionsQuery.isError) return <Alert severity="error">{errorMessage(versionsQuery.error)}</Alert>;
    if (versionsQuery.isLoading) return <Typography color="text.secondary">Loading…</Typography>;

    const editorDialog = (
        <StepEditorDialog
            open={editor !== null}
            testCaseId={testCaseId}
            initialSpec={editor?.spec ?? null}
            baseVersion={editor?.baseVersion ?? 0}
            environment={environment}
            dataColumns={datasetId ? datasetQuery.data?.columns ?? null : []}
            onClose={() => {
                setReloadError(null);
                setEditor(null);
            }}
            onSaved={onSaved}
            onReload={reload}
            notice={reloadError}
        />
    );

    const recordPanel = recording ? (
        <RecordPanel
            open
            testCaseId={testCaseId}
            latest={latest > 0 && current && current.version === latest ? { version: latest, spec: current.spec } : null}
            datasetId={datasetId}
            onBindDataset={onBindDataset}
            onClose={() => setRecording(false)}
            onSaved={(version, warnings) => {
                setRecording(false);
                setSaved({ version, warnings });
                setSelected(null);
                queryClient.invalidateQueries({ queryKey: ['automation', 'versions', testCaseId] });
            }}
        />
    ) : null;
    const recordButton = (
        <Button variant="outlined" color="error" startIcon={<FiberManualRecordIcon />} onClick={() => setRecording(true)}>
            Record
        </Button>
    );

    const savedNotice = saved ? (
        <Alert severity={saved.warnings.length ? 'warning' : 'success'} sx={{ mb: 2 }} onClose={() => setSaved(null)}>
            <div>Saved version {saved.version}</div>
            {saved.warnings.map((w) => (
                <div key={w}>{w}</div>
            ))}
        </Alert>
    ) : null;

    if (versions.length === 0) {
        return (
            <Box sx={{ py: 2 }}>
                {savedNotice}
                <Typography sx={{ mb: 1 }}>No automated test yet</Typography>
                {canAuthor ? (
                    <Stack direction="row" spacing={1}>
                        <Button variant="contained" startIcon={<AddIcon />} onClick={() => setEditor({ spec: null, baseVersion: 0 })}>
                            Create automated test
                        </Button>
                        {canRecord ? recordButton : null}
                    </Stack>
                ) : null}
                {editorDialog}
                {recordPanel}
            </Box>
        );
    }

    return (
        <Box sx={{ py: 1 }}>
            {savedNotice}
            <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
                <TextField select size="small" label="Version" value={shown} onChange={(e) => setSelected(Number(e.target.value))} sx={{ minWidth: 260 }}>
                    {versions.map((v) => (
                        <MenuItem key={v.version} value={v.version}>
                            <ListItemText
                                primary={`v${v.version}${v.version === latest ? ' (latest)' : ''}`}
                                secondary={[v.createdBy ? `by ${nameOf(v.createdBy)}` : null, v.createdAt ? new Date(v.createdAt).toLocaleString() : null].filter(Boolean).join(' · ')}
                            />
                        </MenuItem>
                    ))}
                </TextField>
                {canAuthor && current ? (
                    shown === latest ? (
                        <>
                            <Button variant="outlined" startIcon={<EditIcon />} onClick={() => setEditor({ spec: current.spec, baseVersion: latest })}>
                                Edit steps
                            </Button>
                            {canRecord ? recordButton : null}
                        </>
                    ) : (
                        <Button variant="outlined" startIcon={<RestoreIcon />} onClick={() => setEditor({ spec: current.spec, baseVersion: latest })}>
                            Restore into editor
                        </Button>
                    )
                ) : null}
                {current ? (
                    <Typography variant="caption" color="text.secondary">
                        Application {current.application}
                    </Typography>
                ) : null}
            </Stack>

            {versionQuery.isError ? <Alert severity="error">{errorMessage(versionQuery.error)}</Alert> : null}
            {current ? (
                <>
                    <Box component="ol" aria-label={`Steps of version ${current.version}`} sx={{ pl: 3, my: 1 }}>
                        {current.spec.steps.map((s, i) => (
                            <Typography component="li" key={i} variant="body2" sx={{ py: 0.25 }}>
                                {describeStep(s, groupTitles)}
                            </Typography>
                        ))}
                    </Box>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="subtitle1" component="h3" sx={{ mb: 1 }}>
                        Run
                    </Typography>
                    <RunPanel
                        testCaseId={testCaseId}
                        version={current.version}
                        steps={current.spec.steps}
                        canRun={can('run_automation')}
                        canRunProtected={can('run_protected_environments')}
                        onEnvironmentChange={setEnvironment}
                        onFinished={onFinished}
                        dataset={datasetId && datasetQuery.data ? { columns: datasetQuery.data.columns, rows: datasetQuery.data.rows } : null}
                    />
                </>
            ) : null}
            <Divider sx={{ my: 2 }} />
            <Typography variant="subtitle1" component="h3" sx={{ mb: 1 }}>
                Past results
            </Typography>
            <AutomationResults testCaseId={testCaseId} awaitJobId={awaitJobId} />
            {editorDialog}
            {recordPanel}
        </Box>
    );
}

export default AutomationTab;
