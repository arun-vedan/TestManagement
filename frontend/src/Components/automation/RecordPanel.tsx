import { useEffect, useMemo, useRef, useState } from 'react';
import keycloak from '../../keycloak';
import { useQuery } from '@tanstack/react-query';
import {
    Alert,
    Autocomplete,
    Box,
    Button,
    Chip,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    List,
    ListItem,
    Stack,
    TextField,
    Typography
} from '@mui/material';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import {
    FINISHED_JOB_STATUSES,
    RecordingJob,
    cancelJob,
    createElement,
    errorMessage,
    getRecording,
    listElements,
    listRunners,
    saveVersion,
    startRecording,
    stopRecording
} from '../../api/automationApi';
import { getEnvironments } from '../../api/releaseApi';
import { createDataset, getDataset, updateDataset } from '../../api/datasetApi';
import { AutomationSpec, describeStep } from '../../automation/spec';
import { RecordingSaveError, applyRecording, newProgress, recordedRange } from '../../automation/recordingSave';
import { getCurrentProjectId } from '../../currentProject';

// RC-01 / RC-04 / RC-05: record from the test case. The user picks their own
// running agent and where the browser opens; the agent records there and
// sends each step back live. Then the user reviews what was recorded and
// saves it as the next version, with their own token: new elements first,
// data columns into the case's dataset, then the version.

export interface RecordPanelProps {
    open: boolean;
    testCaseId: string;
    /** The latest version, or null for a first recording. */
    latest: { version: number; spec: AutomationSpec } | null;
    /** The test case's bound dataset (testRepo _id), if any. */
    datasetId: string | null | undefined;
    /** Binds a new dataset to the test case, through the test case's own save. */
    onBindDataset: (datasetId: string) => Promise<void>;
    onSaved: (version: number, warnings: string[]) => void;
    onClose: () => void;
    pollMs?: number;
}

const RUNNER_FRESH_MS = 2 * 60 * 1000;
const SECRET_RE = /\$\{secret\.([A-Za-z0-9_]+)\}/g;
const finished = (job: RecordingJob | undefined) => Boolean(job && FINISHED_JOB_STATUSES.includes(job.status));

export function RecordPanel({ open, testCaseId, latest, datasetId, onBindDataset, onSaved, onClose, pollMs = 1000 }: RecordPanelProps): JSX.Element {
    const projectId = getCurrentProjectId();
    const stepCount = latest ? latest.spec.steps.length : 0;
    const [runnerId, setRunnerId] = useState('');
    const [target, setTarget] = useState('');
    const [url, setUrl] = useState('');
    const [application, setApplication] = useState(latest?.spec.application ?? '');
    const [insertAfter, setInsertAfter] = useState(stepCount);
    const [jobId, setJobId] = useState<string | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [conflict, setConflict] = useState<string | null>(null);
    const progress = useRef(newProgress());

    const runners = useQuery({ queryKey: ['automation', projectId, 'runners'], queryFn: listRunners, enabled: open, staleTime: 15_000 });
    const environments = useQuery({ queryKey: ['automation', projectId, 'environments'], queryFn: getEnvironments, enabled: open, staleTime: 60_000 });
    const elements = useQuery({ queryKey: ['automation', projectId, 'elements'], queryFn: () => listElements(), enabled: open && !latest, staleTime: 30_000 });
    const dataset = useQuery({ queryKey: ['automation', projectId, 'dataset', datasetId], queryFn: () => getDataset(datasetId as string), enabled: open && Boolean(datasetId) });
    const job = useQuery({
        queryKey: ['automation', projectId, 'recording', jobId],
        queryFn: () => getRecording(jobId as string),
        enabled: Boolean(jobId),
        refetchInterval: (q) => (finished(q.state.data as RecordingJob | undefined) || q.state.status === 'error' ? false : pollMs)
    });

    const online = useMemo(
        // Review I3: only your own local agents. Recording opens a browser on that
        // machine and sends back what is typed there.
        () =>
            (runners.data ?? []).filter(
                (r) =>
                    r.kind === 'local' &&
                    r.createdBy === (keycloak.tokenParsed as { sub?: string } | undefined)?.sub &&
                    r.status === 'online' &&
                    r.lastSeenAt &&
                    Date.now() - new Date(r.lastSeenAt).getTime() < RUNNER_FRESH_MS
            ),
        [runners.data]
    );
    const applications = useMemo(() => Array.from(new Set((elements.data ?? []).map((e) => e.application))).sort(), [elements.data]);
    const runnerName = (id: string | undefined) => online.find((r) => r.runnerId === id)?.name ?? (runners.data ?? []).find((r) => r.runnerId === id)?.name ?? 'the runner';
    const firstRow = (): Array<{ name: string; value: string }> => {
        const d = dataset.data;
        if (!d || d.rows.length === 0) return [];
        return d.columns.map((name, i) => ({ name, value: d.rows[0][i] ?? '' }));
    };

    const ready = Boolean(runnerId) && Boolean(target) && (target !== 'url' || /^https?:\/\/\S+$/.test(url)) && application.trim().length > 0 && !busy && (!datasetId || !dataset.isLoading);

    const start = async () => {
        setProblem(null);
        setBusy(true);
        try {
            const created = await startRecording({
                testCaseId,
                runnerId,
                application: application.trim(),
                ...(target === 'url' ? { url } : { environmentId: target }),
                insertAfter,
                data: firstRow()
            });
            setJobId(created.jobId);
        } catch (err) {
            setProblem(errorMessage(err));
        } finally {
            setBusy(false);
        }
    };

    const current = job.data;
    const recording = current?.status === 'passed' ? current.recording : undefined;
    // The merge is built from the job's own starting spec (review #5).
    const baseCount = current?.spec ? (current.spec as AutomationSpec).steps.length : stepCount;

    // Review I2: leaving while a recording is queued or running discards it, so
    // the runner is not left holding an abandoned recorder.
    const live = useRef<{ jobId: string | null; finished: boolean }>({ jobId: null, finished: false });
    live.current = { jobId, finished: finished(current) };
    useEffect(
        () => () => {
            const { jobId: id, finished: done } = live.current;
            if (id && !done) Promise.resolve().then(() => cancelJob(id)).catch(() => undefined);
        },
        []
    );

    const stop = async () => {
        setProblem(null);
        try {
            await stopRecording(jobId as string);
        } catch (err) {
            setProblem(errorMessage(err));
        }
    };
    const discard = async () => {
        setProblem(null);
        try {
            if (jobId && !finished(current)) await cancelJob(jobId);
            onClose();
        } catch (err) {
            setProblem(errorMessage(err));
        }
    };

    const save = async () => {
        if (!recording || !current?.record) return;
        setProblem(null);
        setBusy(true);
        try {
            const out = await applyRecording({
                testCaseId,
                application: current.record.application,
                progress: progress.current,
                recording,
                baseVersion: current.record.baseVersion,
                datasetId,
                range: recordedRange(recording.spec.steps.length, current.record.insertAfter, baseCount),
                api: { createElement, getDataset, updateDataset, createDataset, bindDataset: onBindDataset, saveVersion }
            });
            onSaved(out.version, out.warnings);
        } catch (err) {
            if (err instanceof RecordingSaveError && err.stage === 'version' && err.status === 409) {
                const now = /now version (\d+)/.exec(err.message);
                setConflict(
                    `Someone saved ${testCaseId} while you recorded${now ? ` (now version ${now[1]})` : ''}. The new elements and data columns are kept; record again from the latest version.`
                );
            } else setProblem(err instanceof RecordingSaveError ? err.message : errorMessage(err));
        } finally {
            setBusy(false);
        }
    };

    const range = recording && current?.record ? recordedRange(recording.spec.steps.length, current.record.insertAfter, baseCount) : null;
    const secrets = recording && range
        ? Array.from(new Set(recording.spec.steps.slice(range.start, range.end).flatMap((s) => Array.from(JSON.stringify(s).matchAll(SECRET_RE), (x) => x[1]))))
        : [];

    return (
        <Dialog open={open} onClose={(_e, reason) => (reason === 'backdropClick' || jobId ? undefined : onClose())} maxWidth="md" fullWidth aria-labelledby="record-title">
            <DialogTitle id="record-title">Record · {testCaseId}</DialogTitle>
            <DialogContent>
                {problem ? (
                    <Alert severity="error" sx={{ mb: 2 }}>
                        {problem}
                    </Alert>
                ) : null}
                {conflict ? (
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        {conflict}
                    </Alert>
                ) : null}

                {!jobId ? (
                    <Stack spacing={2} sx={{ mt: 1 }}>
                        {runners.isSuccess && online.length === 0 ? (
                            <Alert severity="info">None of your runners is online. Start the srckube agent on your computer (srckube-agent), then come back.</Alert>
                        ) : null}
                        {runners.isError ? <Alert severity="error">{errorMessage(runners.error)}</Alert> : null}
                        <TextField select size="small" label="Record on" value={runnerId} onChange={(e) => setRunnerId(e.target.value)} SelectProps={{ native: true }} inputProps={{ 'aria-label': 'Record on' }} helperText="A browser opens on this computer.">
                            <option value="">Choose a runner</option>
                            {online.map((r) => (
                                <option key={r.runnerId} value={r.runnerId}>
                                    {r.name}
                                </option>
                            ))}
                        </TextField>
                        <TextField select size="small" label="Open on" value={target} onChange={(e) => setTarget(e.target.value)} SelectProps={{ native: true }} inputProps={{ 'aria-label': 'Open on' }}>
                            <option value="">Choose an environment</option>
                            {(environments.data ?? []).map((e) => (
                                <option key={e._id} value={e._id} disabled={!e.url}>
                                    {e.name}
                                    {e.url ? ` (${e.url})` : ' (no URL)'}
                                </option>
                            ))}
                            <option value="url">Another URL…</option>
                        </TextField>
                        {target === 'url' ? (
                            <TextField size="small" label="URL" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" inputProps={{ 'aria-label': 'URL' }} />
                        ) : null}
                        {latest ? (
                            <Box>
                                <Typography variant="caption" color="text.secondary">
                                    Application
                                </Typography>
                                <Typography>{latest.spec.application}</Typography>
                            </Box>
                        ) : (
                            <Autocomplete
                                freeSolo
                                size="small"
                                options={applications}
                                inputValue={application}
                                onInputChange={(_e, v) => setApplication(v)}
                                renderInput={(params) => <TextField {...params} label="Application" helperText="The app under test, e.g. shop" />}
                            />
                        )}
                        {latest && stepCount > 0 ? (
                            <TextField
                                select
                                size="small"
                                label="Where"
                                value={String(insertAfter)}
                                onChange={(e) => setInsertAfter(Number(e.target.value))}
                                SelectProps={{ native: true }}
                                inputProps={{ 'aria-label': 'Where' }}
                                helperText="Steps before this point are replayed first, then recording starts."
                            >
                                <option value="0">At the start</option>
                                {latest.spec.steps.slice(0, -1).map((s, i) => (
                                    <option key={i} value={String(i + 1)}>
                                        After step {i + 1}: {describeStep(s)}
                                    </option>
                                ))}
                                <option value={String(stepCount)}>At the end (after step {stepCount})</option>
                            </TextField>
                        ) : null}
                        <Typography variant="body2" color="text.secondary">
                            Typed passwords become secrets automatically. Use the recorder's toolbar to add checks, or turn a typed value into a data column.
                        </Typography>
                    </Stack>
                ) : null}

                {jobId && !recording ? (
                    <Box sx={{ mt: 1 }}>
                        {current?.status === 'queued' || !current ? (
                            <Stack direction="row" spacing={1} alignItems="center">
                                <CircularProgress size={16} aria-label="Waiting" />
                                <Typography>Waiting for {runnerName(runnerId)} to open the browser…</Typography>
                            </Stack>
                        ) : null}
                        {current?.status === 'running' ? (
                            <Stack direction="row" spacing={1} alignItems="center">
                                <FiberManualRecordIcon color="error" fontSize="small" />
                                <Typography>
                                    Recording on {runnerName(runnerId)}
                                    {current.stopRequested ? ': finishing…' : '. Use the browser there, then press Stop and review here or on its toolbar.'}
                                </Typography>
                            </Stack>
                        ) : null}
                        {current && ['error', 'failed'].includes(current.status) ? <Alert severity="error">{current.error?.message ?? 'The recording failed'}</Alert> : null}
                        {current?.status === 'cancelled' ? <Alert severity="info">The recording was discarded.</Alert> : null}
                        {job.isError ? <Alert severity="error">{errorMessage(job.error)}</Alert> : null}
                        <List dense aria-label="Recorded so far">
                            {(current?.recordedLines ?? []).map((line, i) => (
                                <ListItem key={i} disableGutters>
                                    {line}
                                </ListItem>
                            ))}
                        </List>
                    </Box>
                ) : null}

                {recording && range ? (
                    <Box component="section" aria-label="Review the recording" sx={{ mt: 1 }}>
                        <Typography variant="subtitle2" component="h3">
                            Steps
                        </Typography>
                        <List dense>
                            {recording.spec.steps.map((s, i) => (
                                <ListItem key={i} disableGutters sx={{ gap: 1 }}>
                                    {i >= range.start && i < range.end ? <Chip size="small" color="primary" label="New" /> : null}
                                    {describeStep(s)}
                                </ListItem>
                            ))}
                        </List>
                        {recording.newElements.length > 0 ? (
                            <>
                                <Typography variant="subtitle2" component="h3">
                                    New elements
                                </Typography>
                                <List dense>
                                    {recording.newElements.map((e) => (
                                        <ListItem key={`${e.page}.${e.name}`} disableGutters>
                                            {e.page}.{e.name}
                                            {recording.fragile.includes(`${e.page}.${e.name}`) ? ' (fragile: give it a test id or a label)' : ''}
                                        </ListItem>
                                    ))}
                                </List>
                            </>
                        ) : null}
                        {recording.samples.length > 0 ? (
                            <>
                                <Typography variant="subtitle2" component="h3">
                                    Data columns
                                </Typography>
                                <Typography variant="body2" color="text.secondary">
                                    {datasetId ? "Added to the test case's dataset, with this value in every row:" : 'A dataset is created for this test case with one row:'}
                                </Typography>
                                <List dense>
                                    {recording.samples.map((s) => (
                                        <ListItem key={s.column} disableGutters>
                                            {s.column} = {s.value}
                                        </ListItem>
                                    ))}
                                </List>
                            </>
                        ) : null}
                        {secrets.length > 0 ? (
                            <Alert severity="info" sx={{ my: 1 }}>
                                Set {secrets.map((name, i) => (
                                    <span key={name}>
                                        {i > 0 ? ', ' : ''}
                                        <strong>{name}</strong>
                                    </span>
                                ))}{' '}
                                on the environment in Settings → Environments before running. The values you typed stayed on your computer.
                            </Alert>
                        ) : null}
                        {recording.notes.length > 0 ? (
                            <Alert severity="warning" sx={{ my: 1 }}>
                                {recording.notes.map((n) => (
                                    <div key={n}>{n}</div>
                                ))}
                            </Alert>
                        ) : null}
                    </Box>
                ) : null}
            </DialogContent>
            <DialogActions>
                {!jobId ? (
                    <>
                        <Button onClick={onClose}>Cancel</Button>
                        <Button variant="contained" startIcon={<FiberManualRecordIcon />} disabled={!ready} onClick={start}>
                            Start recording
                        </Button>
                    </>
                ) : null}
                {jobId && !finished(current) ? (
                    <>
                        <Button color="error" onClick={discard}>
                            Discard
                        </Button>
                        <Button variant="contained" disabled={current?.status !== 'running' || current.stopRequested} onClick={stop}>
                            Stop and review
                        </Button>
                    </>
                ) : null}
                {jobId && finished(current) && !recording ? <Button onClick={onClose}>Close</Button> : null}
                {recording && conflict ? <Button onClick={onClose}>Close</Button> : null}
                {recording && !conflict ? (
                    <>
                        <Button color="error" onClick={onClose}>
                            Discard
                        </Button>
                        <Button variant="contained" disabled={busy} onClick={save}>
                            Save as version {(current?.record?.baseVersion ?? 0) + 1}
                        </Button>
                    </>
                ) : null}
            </DialogActions>
        </Dialog>
    );
}

export default RecordPanel;
