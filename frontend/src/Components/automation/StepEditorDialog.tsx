import { useEffect, useMemo, useState } from 'react';
import {
    Alert,
    AppBar,
    Autocomplete,
    Box,
    Button,
    Checkbox,
    Chip,
    Dialog,
    DialogActions,
    DialogTitle,
    FormControlLabel,
    IconButton,
    List,
    ListItem,
    MenuItem,
    Paper,
    Stack,
    TextField,
    Toolbar,
    Typography
} from '@mui/material';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { InsertOption, StepFields } from './StepFields';
import { ElementFormDialog } from './ElementFormDialog';
import WidgetsOutlinedIcon from '@mui/icons-material/WidgetsOutlined';
import { Element, TestVersion, errorMessage, errorStatus, listElements, listGroups, saveGroupVersion, saveVersion } from '../../api/automationApi';
import {
    ADVANCED_KEYWORDS,
    AutomationSpec,
    EDITABLE_KEYWORDS,
    EditableKeyword,
    KEYWORD_LABELS,
    Step,
    savedVariables,
    blankStep,
    describeStep,
    isEditable,
    setStepElement,
    stepElement,
    stepKeyword,
    switchKeyword
} from '../../automation/spec';
import { LintEnvironment, lintSpec } from '../../automation/lint';
import { getCurrentProjectId } from '../../currentProject';

// AD-02/AD-03/AD-11/AD-12: the full-screen keyword editor. Steps on the left as
// a keyword plus typed fields; lint and the save result on the right. Saving
// posts { spec, baseVersion }: the server refuses with 409 when someone else
// saved first, and the editor keeps the author's steps so nothing is lost.

export interface StepEditorDialogProps {
    open: boolean;
    testCaseId: string;
    /** The spec to start from; null for a new automated test. */
    initialSpec: AutomationSpec | null;
    /** The latest version when the editor opened; 0 when there is none. */
    baseVersion: number;
    environment: LintEnvironment | null;
    onClose: () => void;
    onSaved: (version: TestVersion, warnings: string[]) => void;
    onReload: () => void;
    /** A message from the tab to show at the top of the checks (a failed reload). */
    notice?: string | null;
    /** AD-04: the test case's dataset columns, offered as ${data.x} and linted. */
    dataColumns?: string[] | null;
    /** AD-05: edit a step group (the automation of a shared step) instead of a test. */
    group?: { sharedStepId: string; title: string; params: string[] };
}

interface FieldError { path: string; message: string }

const STEP_PATH_RE = /^steps\[(\d+)\]/;

export function StepEditorDialog({ open, testCaseId, initialSpec, baseVersion, environment, onClose, onSaved, onReload, notice, dataColumns, group }: StepEditorDialogProps): JSX.Element {
    const [application, setApplication] = useState('');
    const [steps, setSteps] = useState<Step[]>([]);
    const [errors, setErrors] = useState<FieldError[]>([]);
    const [saveError, setSaveError] = useState<{ message: string; conflict: boolean } | null>(null);
    const [saving, setSaving] = useState(false);
    const [confirmClose, setConfirmClose] = useState(false);
    // AD-07 / AD-05: Wait and Use group sit behind this switch.
    const [advanced, setAdvanced] = useState(false);
    const [paramsText, setParamsText] = useState('');
    // OR-01: the step whose New element dialog is open.
    const [creatingFor, setCreatingFor] = useState<number | null>(null);
    const queryClient = useQueryClient();

    useEffect(() => {
        if (!open) return;
        setApplication(initialSpec?.application ?? '');
        setSteps(initialSpec ? initialSpec.steps.map((s) => JSON.parse(JSON.stringify(s)) as Step) : [blankStep('open')]);
        setErrors([]);
        setSaveError(null);
        setConfirmClose(false);
        setParamsText(group ? group.params.join(', ') : '');
        setAdvanced(Boolean(initialSpec && initialSpec.steps.some((st) => ADVANCED_KEYWORDS.includes(stepKeyword(st) as EditableKeyword))));
        // Keyed on the group's values, not its object: a parent re-render passes an
        // equal new object, and must not throw away unsaved edits (review I1).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, initialSpec, group?.sharedStepId, group?.params.join(',')]);
    const params = Array.from(new Set(paramsText.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)));

    // Unsaved work is never thrown away without asking (review I1).
    const initialApplication = initialSpec?.application ?? '';
    const initialSteps = initialSpec ? initialSpec.steps : [blankStep('open')];
    const dirty =
        application !== initialApplication || JSON.stringify(steps) !== JSON.stringify(initialSteps) || (group ? params.join(',') !== group.params.join(',') : false);
    const requestClose = () => (dirty ? setConfirmClose(true) : onClose());

    const elementsKey = ['automation', getCurrentProjectId(), 'elements'];
    const elementsQuery = useQuery({ queryKey: elementsKey, queryFn: () => listElements(), enabled: open, staleTime: 30_000 });
    const allElements = useMemo(() => elementsQuery.data ?? [], [elementsQuery.data]);
    const applications = useMemo(() => Array.from(new Set(allElements.map((e) => e.application))).sort(), [allElements]);
    const elements = useMemo(() => allElements.filter((e) => e.application === application), [allElements, application]);

    const groupsQuery = useQuery({ queryKey: ['automation', getCurrentProjectId(), 'groups'], queryFn: listGroups, enabled: open, staleTime: 30_000 });
    // A group never uses itself (review minor): the one being edited is not offered.
    const groups = useMemo(
        () => (groupsQuery.data ?? []).filter((g) => (!application.trim() || g.application === application.trim()) && g.sharedStepId !== group?.sharedStepId),
        [groupsQuery.data, application, group?.sharedStepId]
    );

    const spec: AutomationSpec = { spec: 'srckube/v1', testCase: testCaseId, application: application.trim(), steps };
    const warnings = lintSpec(spec, {
        elementNames: elementsQuery.isSuccess ? elements.map((e) => `${e.page}.${e.name}`) : null,
        environment,
        dataColumns: dataColumns ?? null,
        ...(group ? { params } : {}),
        groups: groupsQuery.isSuccess ? Object.fromEntries(groupsQuery.data.map((g) => [g.sharedStepId, { title: g.title, params: g.params }])) : null
    });

    // AD-04: the references each step's value fields may insert.
    const insertOptions = (index: number): InsertOption[] => [
        ...(dataColumns ?? []).map((name) => ({ group: 'Data' as const, name, reference: `\${data.${name}}` })),
        ...(environment ? [...(environment.url ? ['baseUrl'] : []), ...environment.variables] : ['baseUrl']).map((name) => ({ group: 'Environment' as const, name, reference: `\${env.${name}}` })),
        ...(environment ? environment.secrets : []).map((name) => ({ group: 'Secret' as const, name, reference: `\${secret.${name}}` })),
        ...savedVariables(steps, index).map((name) => ({ group: 'Variable' as const, name, reference: `\${vars.${name}}` })),
        ...(group ? params.map((name) => ({ group: 'Parameter' as const, name, reference: `\${params.${name}}` })) : [])
    ];

    const stepErrors = (i: number) => errors.filter((e) => Number(STEP_PATH_RE.exec(e.path)?.[1]) === i);
    const otherErrors = errors.filter((e) => !STEP_PATH_RE.test(e.path));

    const update = (i: number, s: Step) => setSteps((prev) => prev.map((p, j) => (j === i ? s : p)));
    // Server field errors name steps by position: a rearrangement makes them point at the wrong step.
    const move = (i: number, by: number) => {
        setErrors([]);
        setSteps((prev) => {
            const next = [...prev];
            [next[i], next[i + by]] = [next[i + by], next[i]];
            return next;
        });
    };
    const remove = (i: number) => {
        setErrors([]);
        setSteps((prev) => prev.filter((_p, j) => j !== i));
    };

    const save = async () => {
        setSaving(true);
        setErrors([]);
        setSaveError(null);
        try {
            if (group) {
                const { data, warnings: serverWarnings } = await saveGroupVersion(
                    group.sharedStepId,
                    { spec: 'srckube/v1', group: group.sharedStepId, application: application.trim(), params, steps },
                    baseVersion
                );
                onSaved(data as unknown as TestVersion, serverWarnings);
                return;
            }
            const { data, warnings: serverWarnings } = await saveVersion(testCaseId, spec, baseVersion);
            onSaved(data, serverWarnings);
        } catch (err) {
            const fieldErrors = (err as { response?: { data?: { errors?: FieldError[] } } })?.response?.data?.errors;
            if (Array.isArray(fieldErrors)) setErrors(fieldErrors);
            setSaveError({ message: errorMessage(err), conflict: errorStatus(err) === 409 });
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog fullScreen open={open} disableEscapeKeyDown onClose={() => undefined} aria-labelledby="step-editor-title">
            <AppBar position="sticky" color="default" elevation={1}>
                <Toolbar sx={{ gap: 1 }}>
                    <IconButton edge="start" onClick={requestClose} aria-label="Close editor">
                        <CloseIcon />
                    </IconButton>
                    <Typography id="step-editor-title" variant="h6" component="h2" sx={{ flex: 1 }}>
                        {group ? `Step group · ${group.title} (${group.sharedStepId})` : `Automated test · ${testCaseId}`}
                        <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                            {baseVersion ? `editing from version ${baseVersion}` : 'new'}
                        </Typography>
                    </Typography>
                    <Button onClick={requestClose}>Cancel</Button>
                    <Button variant="contained" onClick={save} disabled={saving || !application.trim() || steps.length === 0}>
                        Save new version
                    </Button>
                </Toolbar>
            </AppBar>
            <Box sx={{ display: 'flex', gap: 2, p: 2, alignItems: 'flex-start', flexWrap: { xs: 'wrap', md: 'nowrap' } }}>
                <Box sx={{ flex: 3, minWidth: 0 }}>
                    <Autocomplete
                        freeSolo
                        size="small"
                        options={applications}
                        inputValue={application}
                        onInputChange={(_e, v) => setApplication(v)}
                        sx={{ maxWidth: 360, mb: 1 }}
                        renderInput={(params) => <TextField {...params} label="Application" helperText="The app under test; its elements are listed in the picker." />}
                    />
                    {group ? (
                        <TextField
                            size="small"
                            label="Parameters"
                            value={paramsText}
                            onChange={(e) => setParamsText(e.target.value)}
                            helperText="Names the tests fill in when they use this group, e.g. user, password. Use them as ${params.user}."
                            sx={{ maxWidth: 480, mb: 1, display: 'flex' }}
                        />
                    ) : null}
                    <Stack direction="row" alignItems="center" spacing={2} sx={{ mb: 1 }}>
                        <Typography variant="body2" color="text.secondary">
                            Steps wait automatically for their element to be ready.
                        </Typography>
                        <FormControlLabel
                            control={<Checkbox size="small" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />}
                            label="Advanced"
                            title="Show explicit waits and step groups"
                        />
                    </Stack>
                    <Stack spacing={1}>
                        {steps.map((step, i) => {
                            const own = stepErrors(i);
                            return (
                                <Paper key={i} variant="outlined" role="group" aria-label={`Step ${i + 1}`} sx={{ p: 1 }}>
                                    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                                        <Typography sx={{ width: 24, textAlign: 'right' }} color="text.secondary">
                                            {i + 1}
                                        </Typography>
                                        {isEditable(step) ? (
                                            <>
                                                <TextField
                                                    select
                                                    size="small"
                                                    label="Keyword"
                                                    value={stepKeyword(step)}
                                                    onChange={(e) => update(i, switchKeyword(step, e.target.value as EditableKeyword))}
                                                    sx={{ minWidth: 120 }}
                                                >
                                                    {EDITABLE_KEYWORDS.filter((k) => advanced || !ADVANCED_KEYWORDS.includes(k) || k === stepKeyword(step)).map((k) => (
                                                        <MenuItem key={k} value={k}>
                                                            {KEYWORD_LABELS[k]}
                                                        </MenuItem>
                                                    ))}
                                                </TextField>
                                                <StepFields step={step} elements={elements} onChange={(s) => update(i, s)} options={insertOptions(i)} groups={groups} />
                                                {stepElement(step) !== undefined ? (
                                                    <IconButton
                                                        size="small"
                                                        aria-label={`New element for step ${i + 1}`}
                                                        title="New element"
                                                        disabled={!application.trim()}
                                                        onClick={() => setCreatingFor(i)}
                                                    >
                                                        <WidgetsOutlinedIcon fontSize="small" />
                                                    </IconButton>
                                                ) : null}
                                            </>
                                        ) : (
                                            <>
                                                <Chip size="small" label="API step" />
                                                <Typography sx={{ flex: 1 }}>{describeStep(step)}</Typography>
                                                <Typography variant="caption" color="text.secondary">
                                                    Kept as it is; API steps are edited in a later release.
                                                </Typography>
                                            </>
                                        )}
                                        <Box sx={{ ml: 'auto' }}>
                                            <IconButton size="small" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                                                <ArrowUpwardIcon fontSize="small" />
                                            </IconButton>
                                            <IconButton size="small" aria-label={`Move step ${i + 1} down`} disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
                                                <ArrowDownwardIcon fontSize="small" />
                                            </IconButton>
                                            <IconButton size="small" aria-label={`Delete step ${i + 1}`} disabled={steps.length === 1} onClick={() => remove(i)}>
                                                <DeleteOutlineIcon fontSize="small" />
                                            </IconButton>
                                        </Box>
                                    </Stack>
                                    {own.map((e) => (
                                        <Typography key={`${e.path}${e.message}`} variant="body2" color="error" sx={{ ml: 4, mt: 0.5 }}>
                                            {e.message}
                                        </Typography>
                                    ))}
                                </Paper>
                            );
                        })}
                    </Stack>
                    <Button startIcon={<AddIcon />} sx={{ mt: 1 }} onClick={() => {
                            setErrors([]);
                            setSteps((prev) => [...prev, blankStep('click')]);
                        }}
                    >
                        Add step
                    </Button>
                </Box>
                <Box sx={{ flex: 2, minWidth: 260 }} component="aside" aria-label="Checks">
                    {notice ? (
                        <Alert severity="error" sx={{ mb: 2 }}>
                            {notice}
                        </Alert>
                    ) : null}
                    {saveError ? (
                        <Alert
                            severity="error"
                            sx={{ mb: 2 }}
                            action={
                                saveError.conflict ? (
                                    <Button color="inherit" size="small" onClick={onReload}>
                                        Reload latest
                                    </Button>
                                ) : undefined
                            }
                        >
                            {saveError.message}
                            {otherErrors.map((e) => (
                                <div key={`${e.path}${e.message}`}>
                                    {e.path ? `${e.path}: ` : ''}
                                    {e.message}
                                </div>
                            ))}
                        </Alert>
                    ) : null}
                    <Typography variant="subtitle1" component="h3">
                        Before you run
                    </Typography>
                    {elementsQuery.isError ? (
                        <Alert severity="warning" sx={{ my: 1 }}>
                            The object repository could not be loaded: {errorMessage(elementsQuery.error)}
                        </Alert>
                    ) : null}
                    {warnings.length === 0 ? (
                        <Typography variant="body2" color="text.secondary">
                            No problems found.
                        </Typography>
                    ) : (
                        <List dense>
                            {warnings.map((w, j) => (
                                <ListItem key={j} disableGutters sx={{ alignItems: 'flex-start', gap: 1 }}>
                                    <WarningAmberIcon fontSize="small" color="warning" />
                                    <Typography variant="body2">{w.message}</Typography>
                                </ListItem>
                            ))}
                        </List>
                    )}
                    {!environment && !group ? (
                        <Typography variant="caption" color="text.secondary">
                            Pick an environment in the Run panel to check its variables and secrets too.
                        </Typography>
                    ) : null}
                </Box>
            </Box>
            <ElementFormDialog
                open={creatingFor !== null}
                elements={allElements}
                application={application.trim()}
                onClose={() => setCreatingFor(null)}
                onCreated={(created) => {
                    const i = creatingFor;
                    setCreatingFor(null);
                    queryClient.setQueryData<Element[]>(elementsKey, (old) => [...(old ?? []), created]);
                    queryClient.invalidateQueries({ queryKey: elementsKey });
                    if (i !== null) setSteps((prev) => prev.map((p, j) => (j === i ? setStepElement(p, `${created.page}.${created.name}`) : p)));
                }}
            />
            <Dialog open={confirmClose} onClose={() => setConfirmClose(false)} PaperProps={{ role: 'alertdialog', 'aria-labelledby': 'discard-title' } as object}>
                <DialogTitle id="discard-title">Discard your changes?</DialogTitle>
                <DialogActions>
                    <Button onClick={() => setConfirmClose(false)} autoFocus>
                        Keep editing
                    </Button>
                    <Button
                        color="error"
                        onClick={() => {
                            setConfirmClose(false);
                            onClose();
                        }}
                    >
                        Discard
                    </Button>
                </DialogActions>
            </Dialog>
        </Dialog>
    );
}

export default StepEditorDialog;
