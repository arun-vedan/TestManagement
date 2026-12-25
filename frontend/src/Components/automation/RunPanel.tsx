import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, List, ListItem, ListItemText, MenuItem, Stack, TextField, Typography } from '@mui/material';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { useQuery } from '@tanstack/react-query';
import {
    FINISHED_JOB_STATUSES,
    Job,
    JobStep,
    RunEnvironmentSettings,
    cancelJob,
    errorMessage,
    getJob,
    isUnavailable,
    listRunEnvironments,
    listRunners,
    queueJob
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
}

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

export function RunPanel({ testCaseId, version, steps, canRun, canRunProtected, onEnvironmentChange, onFinished, pollMs = 1000 }: RunPanelProps): JSX.Element {
    const [environmentId, setEnvironmentId] = useState('');
    const [jobId, setJobId] = useState<string | null>(null);
    const [queued, setQueued] = useState<Job | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const reported = useRef<string | null>(null);

    // Keyed by project: switching project is client-side and keeps the cache (review I2).
    const projectId = getCurrentProjectId();
    const runners = useQuery({ queryKey: ['automation', projectId, 'runners'], queryFn: listRunners, staleTime: 15_000 });
    const environments = useQuery({ queryKey: ['automation', projectId, 'environments'], queryFn: getEnvironments, staleTime: 60_000 });
    const runSettings = useQuery({ queryKey: ['automation', projectId, 'run-environments'], queryFn: listRunEnvironments, staleTime: 60_000 });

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
    const job = jobQuery.data ?? queued;

    useEffect(() => {
        if (job && isFinished(job) && reported.current !== job.jobId) {
            reported.current = job.jobId;
            onFinished(job);
        }
    }, [job, onFinished]);

    const unavailable = runners.isError && isUnavailable(runners.error);
    const runnerReady = (runners.data ?? []).some((r) => r.status === 'online' && r.lastSeenAt && Date.now() - new Date(r.lastSeenAt).getTime() < RUNNER_FRESH_MS);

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
            const created = await queueJob({ testCaseId, version, environmentId: environmentId || null });
            reported.current = null;
            setQueued(created);
            setJobId(created.jobId);
        } catch (err) {
            setActionError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    };

    const cancel = async () => {
        if (!job) return;
        setActionError(null);
        try {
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

    const active = job && !isFinished(job);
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
                    Runs version {version} in Chromium.
                </Typography>
            </Stack>
            {runners.isSuccess && !runnerReady ? (
                <Alert severity="warning" sx={{ mt: 1 }}>
                    No runner is online: start the srckube agent on a machine that can reach the app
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
