import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Checkbox, Chip, Collapse, FormControlLabel, List, ListItem, ListItemButton, ListItemText, MenuItem, Stack, TextField, Typography } from '@mui/material';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { useQuery } from '@tanstack/react-query';
import {
    Browser,
    FINISHED_JOB_STATUSES,
    Job,
    JobStep,
    RunEnvironmentSettings,
    cancelJob,
    errorMessage,
    getJob,
    getRunsForCase,
    isUnavailable,
    listBatch,
    listRunEnvironments,
    listRunners,
    queueRun
} from '../../api/automationApi';
import { getEnvironments } from '../../api/releaseApi';
import { Step, describeStep } from '../../automation/spec';
import { LintEnvironment } from '../../automation/lint';
import { getCurrentProjectId } from '../../currentProject';

// PB-01, light: queue the saved version on an environment and watch each step.
// Status is polled (every second by default) while the job is queued or
// running, and polling stops on any finished status. A protected environment
// is shown but disabled for someone without run_protected_environments; the
// server refuses it anyway (403), and that message is shown if it happens.

export interface RunPanelProps {
    testCaseId: string;
    version: number;
    steps: Step[];
    canRun: boolean;
    canRunProtected: boolean;
    onEnvironmentChange: (env: LintEnvironment | null) => void;
    onFinished: (job: Job) => void;
    pollMs?: number;
    /** PB-06: the case's bound dataset, when it has one. */
    dataset?: { columns: string[]; rows: string[][] } | null;
}

const BROWSERS: Array<{ value: Browser; label: string }> = [
    { value: 'chromium', label: 'Chromium' },
    { value: 'firefox', label: 'Firefox' },
    { value: 'webkit', label: 'WebKit (Safari)' }
];
const VIEWPORTS: Array<{ value: string; label: string; size?: { width: number; height: number } }> = [
    { value: '', label: "The runner's default" },
    { value: '1280x720', label: 'Laptop, 1280 × 720', size: { width: 1280, height: 720 } },
    { value: '1920x1080', label: 'Desktop, 1920 × 1080', size: { width: 1920, height: 1080 } },
    { value: '390x844', label: 'Phone, 390 × 844', size: { width: 390, height: 844 } }
];
const rowLabel = (columns: string[], row: string[]) => columns.map((c, i) => `${c} = ${row[i] ?? ''}`).join(', ');

const RUNNER_FRESH_MS = 2 * 60 * 1000;

type StepState = 'waiting' | 'running' | 'passed' | 'failed' | 'not run';

const STATE_COLOR: Record<StepState, 'default' | 'info' | 'success' | 'error'> = {
    waiting: 'default',
    running: 'info',
    passed: 'success',
    failed: 'error',
    'not run': 'default'
};

const isFinished = (job: Job | undefined) => Boolean(job && FINISHED_JOB_STATUSES.includes(job.status));

function stepState(index: number, job: Job): { state: StepState; report?: JobStep } {
    const report = job.steps.find((s) => s.index === index);
    if (report) return { state: report.status, report };
    if (isFinished(job)) return { state: 'not run' };
    const next = job.steps.length === 0 ? 0 : Math.max(...job.steps.map((s) => s.index)) + 1;
    return { state: job.status === 'running' && index === next ? 'running' : 'waiting' };
}

export function RunPanel({ testCaseId, version, steps, canRun, canRunProtected, onEnvironmentChange, onFinished, pollMs = 1000, dataset }: RunPanelProps): JSX.Element {
    const [environmentId, setEnvironmentId] = useState('');
    const [jobId, setJobId] = useState<string | null>(null);
    const [queued, setQueued] = useState<Job | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const reported = useRef<string | null>(null);
    // PB-04 / PB-06 / RS-01: what to run on, with what data, into which run.
    const [browser, setBrowser] = useState<Browser>('chromium');
    const [headed, setHeaded] = useState(false);
    const [dataChoice, setDataChoice] = useState('all');
    // 'new' rather than '': MUI shows nothing for an empty-string option.
    const [targetRun, setTargetRun] = useState('new');
    const [moreOptions, setMoreOptions] = useState(false);
    const [viewport, setViewport] = useState('');
    const [locale, setLocale] = useState('');
    const [batchId, setBatchId] = useState<string | null>(null);
    const [shownIteration, setShownIteration] = useState<string | null>(null);

    // Keyed by project: switching project is client-side and keeps the cache (review I2).
    const projectId = getCurrentProjectId();
    const runners = useQuery({ queryKey: ['automation', projectId, 'runners'], queryFn: listRunners, staleTime: 15_000 });
    const environments = useQuery({ queryKey: ['automation', projectId, 'environments'], queryFn: getEnvironments, staleTime: 60_000 });
    const runSettings = useQuery({ queryKey: ['automation', projectId, 'run-environments'], queryFn: listRunEnvironments, staleTime: 60_000 });

    const runsForCase = useQuery({ queryKey: ['automation', projectId, 'runs-for-case', testCaseId], queryFn: () => getRunsForCase(testCaseId), staleTime: 30_000 });
    const hasData = Boolean(dataset && dataset.rows.length > 0);

    const settingsById = useMemo(() => {
        const map = new Map<string, RunEnvironmentSettings>();
        (runSettings.data ?? []).forEach((s) => map.set(s.environmentId, s));
        return map;
    }, [runSettings.data]);

    const jobQuery = useQuery({
        queryKey: ['automation', 'job', jobId],
        queryFn: () => getJob(jobId as string),
        enabled: Boolean(jobId),
        refetchInterval: (q) => (isFinished(q.state.data as Job | undefined) || q.state.status === 'error' ? false : pollMs)
    });
    // PB-06: a data-driven run is a batch, one job per row.
    const batchQuery = useQuery({
        queryKey: ['automation', projectId, 'batch', batchId],
        queryFn: () => listBatch(batchId as string),
        enabled: Boolean(batchId),
        refetchInterval: (q) => {
            const jobs = q.state.data as Job[] | undefined;
            return (jobs && jobs.length > 0 && jobs.every(isFinished)) || q.state.status === 'error' ? false : pollMs;
        }
    });
    const iterations = useMemo(() => [...(batchQuery.data ?? [])].sort((a, b) => (a.iterationIndex ?? 0) - (b.iterationIndex ?? 0)), [batchQuery.data]);
    const batchDone = batchId !== null && iterations.length > 0 && iterations.every(isFinished);
    const job = batchId ? iterations.find((j) => j.jobId === shownIteration) ?? null : jobQuery.data ?? queued;

    useEffect(() => {
        if (batchId) {
            if (batchDone && reported.current !== batchId) {
                reported.current = batchId;
                // The tab waits for this job's result; any iteration that ran will do.
                const started = iterations.filter((j) => j.startedAt);
                onFinished(started.length > 0 ? started[started.length - 1] : iterations[iterations.length - 1]);
            }
            return;
        }
        if (job && isFinished(job) && reported.current !== job.jobId) {
            reported.current = job.jobId;
            onFinished(job);
        }
    }, [job, onFinished, batchId, batchDone, iterations]);

    const unavailable = runners.isError && isUnavailable(runners.error);
    const freshRunners = (runners.data ?? []).filter((r) => r.status === 'online' && r.lastSeenAt && Date.now() - new Date(r.lastSeenAt).getTime() < RUNNER_FRESH_MS);
    const runnerReady = freshRunners.length > 0;
    // Review I4: jobs need browser:<name>; say so when no online runner has it.
    const browserReady = freshRunners.some((r) => !r.capabilities || r.capabilities.includes(`browser:${browser}`));

    const chooseEnvironment = (id: string) => {
        setEnvironmentId(id);
        const env = (environments.data ?? []).find((e) => e._id === id);
        if (!env) return onEnvironmentChange(null);
        const settings = settingsById.get(id);
        onEnvironmentChange({
            name: env.name,
            url: env.url || undefined,
            variables: settings ? settings.variables.map((v) => v.name) : [],
            secrets: settings ? settings.secrets.map((s) => s.name) : []
        });
    };

    const run = async () => {
        setBusy(true);
        setActionError(null);
        try {
            const size = VIEWPORTS.find((v) => v.value === viewport)?.size;
            const out = await queueRun({
                testCaseId,
                version,
                environmentId: environmentId || null,
                browser,
                ...(headed ? { headed: true } : {}),
                ...(hasData && dataChoice !== 'none' ? { dataRows: dataChoice === 'all' ? ('all' as const) : [Number(dataChoice.slice(4))] } : {}),
                ...(targetRun !== 'new' ? { testExecutionId: targetRun } : {}),
                ...(size ? { viewport: size } : {}),
                ...(locale.trim() ? { locale: locale.trim() } : {})
            });
            reported.current = null;
            if (out.batchId) {
                setBatchId(out.batchId);
                setShownIteration(null);
                setJobId(null);
                setQueued(null);
            } else {
                setBatchId(null);
                setQueued(out.job);
                setJobId(out.job.jobId);
            }
        } catch (err) {
            setActionError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    };

    const cancel = async () => {
        setActionError(null);
        try {
            if (batchId) {
                for (const j of iterations.filter((x) => !isFinished(x))) await cancelJob(j.jobId);
                await batchQuery.refetch();
                return;
            }
            if (!job) return;
            await cancelJob(job.jobId);
            await jobQuery.refetch();
        } catch (err) {
            setActionError(errorMessage(err));
        }
    };

    if (unavailable) {
        return (
            <Alert severity="info" variant="outlined">
                Automated runs aren&apos;t available on this server yet
            </Alert>
        );
    }

    const active = batchId ? !batchDone : job && !isFinished(job);
    // The job's own spec names its steps, so a version changed or saved meanwhile
    // never relabels them (review I3).
    const shownSteps = job?.spec?.steps ?? steps;

    return (
        <Box>
            <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                <TextField
                    select
                    size="small"
                    label="Environment"
                    value={environmentId}
                    onChange={(e) => chooseEnvironment(e.target.value)}
                    sx={{ minWidth: 220 }}
                    disabled={Boolean(active)}
                >
                    <MenuItem value="">
                        <ListItemText primary="No environment" />
                    </MenuItem>
                    {(environments.data ?? []).map((env) => {
                        const isProtected = Boolean(settingsById.get(env._id)?.protected);
                        const blocked = isProtected && !canRunProtected;
                        return (
                            <MenuItem key={env._id} value={env._id} disabled={blocked}>
                                <ListItemText
                                    primary={isProtected ? `${env.name} (protected)` : env.name}
                                    secondary={blocked ? 'Protected: needs a manager' : env.url}
                                />
                            </MenuItem>
                        );
                    })}
                </TextField>
                <TextField select size="small" label="Browser" value={browser} onChange={(e) => setBrowser(e.target.value as Browser)} sx={{ minWidth: 150 }} disabled={Boolean(active)}>
                    {BROWSERS.map((b) => (
                        <MenuItem key={b.value} value={b.value}>
                            {b.label}
                        </MenuItem>
                    ))}
                </TextField>
                {hasData && dataset ? (
                    <TextField select size="small" label="Data" value={dataChoice} onChange={(e) => setDataChoice(e.target.value)} sx={{ minWidth: 200 }} disabled={Boolean(active)}>
                        <MenuItem value="all">All {dataset.rows.length} rows</MenuItem>
                        {dataset.rows.map((row, i) => (
                            <MenuItem key={i} value={`row:${i}`}>
                                Row {i}: {rowLabel(dataset.columns, row)}
                            </MenuItem>
                        ))}
                        <MenuItem value="none">No data</MenuItem>
                    </TextField>
                ) : null}
                <TextField select size="small" label="Record results in" value={targetRun} onChange={(e) => setTargetRun(e.target.value)} sx={{ minWidth: 200 }} disabled={Boolean(active)}>
                    <MenuItem value="new">A new run</MenuItem>
                    {(runsForCase.data ?? []).filter((r) => r.source !== 'automation').map((r) => (
                        <MenuItem key={r.runId} value={r.runId}>
                            {r.runName}
                        </MenuItem>
                    ))}
                </TextField>
                <FormControlLabel control={<Checkbox size="small" checked={headed} onChange={(e) => setHeaded(e.target.checked)} disabled={Boolean(active)} />} label="Show the browser" />
                <Button size="small" onClick={() => setMoreOptions((v) => !v)} aria-expanded={moreOptions}>
                    More options
                </Button>
                {canRun ? (
                    active ? (
                        <Button variant="outlined" color="warning" onClick={cancel} disabled={Boolean(job?.cancelRequested)}>
                            Cancel run
                        </Button>
                    ) : (
                        <Button variant="contained" startIcon={<PlayArrowIcon />} onClick={run} disabled={busy}>
                            Run
                        </Button>
                    )
                ) : null}
                <Typography variant="caption" color="text.secondary">
                    Runs version {version} in {BROWSERS.find((b) => b.value === browser)?.label.replace(/ \(.*\)$/, '')}
                    {headed ? ', on screen' : ''}.
                </Typography>
            </Stack>
            <Collapse in={moreOptions}>
                <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                    <TextField select size="small" label="Viewport" value={viewport} onChange={(e) => setViewport(e.target.value)} sx={{ minWidth: 220 }} disabled={Boolean(active)}>
                        {VIEWPORTS.map((v) => (
                            <MenuItem key={v.value} value={v.value}>
                                {v.label}
                            </MenuItem>
                        ))}
                    </TextField>
                    <TextField size="small" label="Locale" placeholder="e.g. en-GB" value={locale} onChange={(e) => setLocale(e.target.value)} sx={{ width: 140 }} disabled={Boolean(active)} />
                </Stack>
            </Collapse>
            {runners.isSuccess && !runnerReady ? (
                <Alert severity="warning" sx={{ mt: 1 }}>
                    No runner is online: start the srckube agent on a machine that can reach the app
                </Alert>
            ) : null}
            {runnerReady && !browserReady ? (
                <Alert severity="warning" sx={{ mt: 1 }}>
                    {`No online runner can run ${BROWSERS.find((b) => b.value === browser)?.label}: the run will wait until one with browser:${browser} connects`}
                </Alert>
            ) : null}
            {actionError ? (
                <Alert severity="error" sx={{ mt: 1 }}>
                    {actionError}
                </Alert>
            ) : null}
            {jobQuery.isError ? (
                <Alert severity="error" sx={{ mt: 1 }}>
                    {errorMessage(jobQuery.error)}
                </Alert>
            ) : null}
            {batchId ? (
                <Box sx={{ mt: 2 }}>
                    <Typography role="status" aria-live="polite" variant="subtitle2">
                        {batchDone
                            ? `${iterations.filter((j) => j.status === 'passed').length} of ${iterations.length} passed`
                            : `Running ${iterations.length || ''} iterations…`}
                    </Typography>
                    <List dense aria-label="Iterations">
                        {iterations.map((it) => (
                            <ListItem key={it.jobId} disablePadding>
                                <ListItemButton selected={shownIteration === it.jobId} onClick={() => setShownIteration(shownIteration === it.jobId ? null : it.jobId)} sx={{ gap: 1, alignItems: 'flex-start' }}>
                                    <Chip size="small" label={it.status} color={it.status === 'passed' ? 'success' : it.status === 'failed' || it.status === 'error' ? 'error' : 'default'} sx={{ minWidth: 72 }} />
                                    <ListItemText
                                        primary={`Iteration ${it.iterationIndex ?? 0}${it.iterationValues?.length ? ` (${it.iterationValues.map((v) => `${v.name} = ${v.value}`).join(', ')})` : ''}`}
                                        secondary={it.error?.message}
                                    />
                                </ListItemButton>
                            </ListItem>
                        ))}
                    </List>
                </Box>
            ) : null}
            {job ? (
                <Box sx={{ mt: 2 }}>
                    <Typography role="status" aria-live="polite" variant="subtitle2">
                        {job.jobId} {job.cancelRequested && !isFinished(job) ? 'cancelling' : job.status}
                        {job.automationVersion ? ` · version ${job.automationVersion}` : ''}
                    </Typography>
                    {job.error?.message ? (
                        <Alert severity={job.status === 'cancelled' ? 'info' : 'error'} sx={{ mt: 1 }}>
                            {job.error.message}
                        </Alert>
                    ) : null}
                    <List dense aria-label="Run steps">
                        {shownSteps.map((step, i) => {
                            const { state, report } = stepState(i, job);
                            return (
                                <ListItem key={i} aria-label={`Step ${i + 1}`} disableGutters sx={{ gap: 1, alignItems: 'flex-start' }}>
                                    <Chip size="small" label={state} color={STATE_COLOR[state]} variant={state === 'waiting' || state === 'not run' ? 'outlined' : 'filled'} sx={{ minWidth: 72 }} />
                                    <ListItemText
                                        primary={`${i + 1}. ${describeStep(step)}`}
                                        secondary={
                                            report ? (
                                                <>
                                                    {report.durationMs !== undefined ? `${report.durationMs} ms` : null}
                                                    {report.error?.message ? <span style={{ display: 'block' }}>{report.error.message}</span> : null}
                                                </>
                                            ) : undefined
                                        }
                                    />
                                </ListItem>
                            );
                        })}
                    </List>
                </Box>
            ) : null}
        </Box>
    );
}

export default RunPanel;
