import { useState } from 'react';
import { Alert, IconButton, Snackbar, Tooltip } from '@mui/material';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import { useQueryClient } from '@tanstack/react-query';
import { errorMessage, errorStatus, getGroup } from '../../api/automationApi';
import { AutomationSpec } from '../../automation/spec';
import { getCurrentProjectId } from '../../currentProject';
import { StepEditorDialog } from './StepEditorDialog';

// AD-05: a shared step's automated steps (its step group), edited in the same
// full-screen editor as a test, in group mode. Tests then use it with
// "Use group". Authors only (the caller decides whether to show it).

interface Loaded {
    spec: AutomationSpec | null;
    baseVersion: number;
    params: string[];
}

export function GroupAutomationButton({ sharedStepId, title }: { sharedStepId: string; title: string }): JSX.Element {
    const queryClient = useQueryClient();
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [message, setMessage] = useState<{ severity: 'success' | 'warning' | 'error'; lines: string[] } | null>(null);

    const open = async () => {
        try {
            const g = await getGroup(sharedStepId);
            setLoaded({ spec: { spec: 'srckube/v1', testCase: '', application: g.group.application, steps: g.group.steps }, baseVersion: g.version, params: g.group.params });
        } catch (err) {
            if (errorStatus(err) === 404) setLoaded({ spec: null, baseVersion: 0, params: [] });
            else setMessage({ severity: 'error', lines: [errorMessage(err)] });
        }
    };

    return (
        <>
            <Tooltip title="Automated steps (step group)">
                <IconButton size="small" aria-label={`Automate ${title}`} onClick={open}>
                    <SmartToyOutlinedIcon fontSize="small" />
                </IconButton>
            </Tooltip>
            {loaded ? (
                <StepEditorDialog
                    open
                    testCaseId=""
                    initialSpec={loaded.spec}
                    baseVersion={loaded.baseVersion}
                    environment={null}
                    group={{ sharedStepId, title, params: loaded.params }}
                    onClose={() => setLoaded(null)}
                    onReload={() => {
                        setLoaded(null);
                        void open();
                    }}
                    onSaved={(version, warnings) => {
                        setLoaded(null);
                        queryClient.invalidateQueries({ queryKey: ['automation', getCurrentProjectId(), 'groups'] });
                        setMessage({ severity: warnings.length ? 'warning' : 'success', lines: [`Saved version ${version.version} of ${title}'s automated steps`, ...warnings] });
                    }}
                />
            ) : null}
            <Snackbar open={Boolean(message)} autoHideDuration={8000} onClose={() => setMessage(null)}>
                {message ? (
                    <Alert severity={message.severity} onClose={() => setMessage(null)}>
                        {message.lines.map((l) => (
                            <div key={l}>{l}</div>
                        ))}
                    </Alert>
                ) : undefined}
            </Snackbar>
        </>
    );
}

export default GroupAutomationButton;
