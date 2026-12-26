import { useEffect, useState } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Chip, List, ListItem, ListItemText, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { useQuery } from '@tanstack/react-query';
import { AutomationResult, errorMessage, getAutomationResults } from '../../api/automationApi';

// RS-02: the case's automated results across runs, newest first. A finished
// job's result travels through the automation-result stream, so it lags the
// job by a moment: after a run, the list refreshes until that job's row is
// there (or the wait runs out).

export interface AutomationResultsProps {
    testCaseId: string;
    /** A job just finished: refresh until its row arrives. */
    awaitJobId?: string | null;
    pollMs?: number;
    awaitForMs?: number;
}

const STATUS_COLOR: Record<string, 'success' | 'error' | 'warning' | 'default'> = { Pass: 'success', Fail: 'error', Blocked: 'warning' };

const seconds = (ms?: number) => (ms === undefined ? '' : `${(ms / 1000).toFixed(1)} s`);
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '');

function summaryLine(r: AutomationResult): string {
    const values = r.iterationValues ? Object.entries(r.iterationValues).map(([k, v]) => `${k} = ${v}`).join(', ') : '';
    // PB-06: an iteration of a data-driven run says which row it ran with.
    const run = values || (r.iterationIndex ?? 0) > 0 ? `${r.runName} · iteration ${r.iterationIndex ?? 0}${values ? ` (${values})` : ''}` : r.runName;
    return [r.automationVersion ? `v${r.automationVersion}` : null, r.environmentName || 'no environment', run, when(r.finishedAt), seconds(r.durationMs)]
        .filter(Boolean)
        .join(' · ');
}

export function AutomationResults({ testCaseId, awaitJobId = null, pollMs = 2000, awaitForMs = 30_000 }: AutomationResultsProps): JSX.Element {
    const [awaitingSince, setAwaitingSince] = useState<number | null>(null);
    useEffect(() => setAwaitingSince(awaitJobId ? Date.now() : null), [awaitJobId]);

    const query = useQuery({
        queryKey: ['automation', 'results', testCaseId],
        queryFn: () => getAutomationResults(testCaseId),
        refetchInterval: (q) => {
            if (!awaitJobId || awaitingSince === null || Date.now() - awaitingSince > awaitForMs) return false;
            const rows = (q.state.data as AutomationResult[] | undefined) ?? [];
            return rows.some((r) => r.automationJobId === awaitJobId) ? false : pollMs;
        }
    });

    if (query.isError) return <Alert severity="error">{errorMessage(query.error)}</Alert>;
    if (query.isLoading) return <Typography variant="body2" color="text.secondary">Loading results…</Typography>;
    const rows = query.data ?? [];
    if (rows.length === 0) return <Typography variant="body2" color="text.secondary">No automated results yet</Typography>;

    return (
        <Box>
            {rows.map((r) => (
                <Accordion key={`${r.runId}-${r.automationJobId}`} disableGutters variant="outlined">
                    <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls={`result-${r.automationJobId}-content`} id={`result-${r.automationJobId}-header`}>
                        <Chip size="small" label={r.status} color={STATUS_COLOR[r.status] ?? 'default'} sx={{ mr: 1 }} />
                        <Typography variant="body2">{summaryLine(r)}</Typography>
                    </AccordionSummary>
                    <AccordionDetails>
                        {r.errorMessage ? (
                            <Alert severity="error" sx={{ mb: 1 }}>
                                {r.errorMessage}
                            </Alert>
                        ) : null}
                        <List dense>
                            {r.automationSteps.map((s) => (
                                <ListItem key={s.index} disableGutters>
                                    <ListItemText
                                        primary={`${s.index + 1}. ${s.summary || s.keyword}`}
                                        secondary={[s.status, s.durationMs !== undefined ? `${s.durationMs} ms` : null, s.errorMessage].filter(Boolean).join(' · ')}
                                    />
                                </ListItem>
                            ))}
                        </List>
                        <Typography variant="caption" color="text.secondary">
                            {r.automationJobId}
                            {r.runnerId ? ` · runner ${r.runnerId}` : ''}
                            {r.browser ? ` · ${r.browser}` : ''}
                        </Typography>
                    </AccordionDetails>
                </Accordion>
            ))}
        </Box>
    );
}

export default AutomationResults;
