import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
    Alert,
    Box,
    Button,
    Chip,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogContentText,
    DialogTitle,
    Divider,
    List,
    ListItem,
    ListItemText,
    Stack,
    Typography
} from '@mui/material';
import { Element, Locator, deleteElement, errorMessage, getElementUsage, updateElementLocators } from '../../api/automationApi';
import { checkLocatorList } from '../../automation/elements';
import { describeStep } from '../../automation/spec';
import { getCurrentProjectId } from '../../currentProject';
import { LocatorListEditor } from './LocatorListEditor';

// OR-02/OR-03: one element. Its identity (application, page, name) is fixed:
// steps refer to Page.Name, so only the locators change, and every test that
// uses the element picks them up on its next run.

export interface ElementDetailProps {
    element: Element;
    canAuthor: boolean;
    canDelete: boolean;
    onSaved: (element: Element) => void;
    onDeleted: () => void;
}

const same = (a: Locator[], b: Locator[]) => JSON.stringify(a) === JSON.stringify(b);

export function ElementDetail({ element, canAuthor, canDelete, onSaved, onDeleted }: ElementDetailProps): JSX.Element {
    const fullName = `${element.page}.${element.name}`;
    const [locators, setLocators] = useState<Locator[]>(element.locators);
    const [problem, setProblem] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);
    const [saving, setSaving] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);

    // The saved element comes back through the parent after a save, so only
    // the locators follow it; messages stay. Another element is a remount
    // (the parent keys this by elementId).
    useEffect(() => {
        setLocators(element.locators);
    }, [element]);

    const usage = useQuery({
        queryKey: ['automation', getCurrentProjectId(), 'usage', element.application, fullName],
        queryFn: () => getElementUsage(element.application, fullName)
    });
    const users = usage.data ?? [];
    const dirty = !same(locators, element.locators);

    const save = async () => {
        const bad = checkLocatorList(locators);
        setSaved(false);
        if (bad) {
            setProblem(bad);
            return;
        }
        setProblem(null);
        setSaving(true);
        try {
            const updated = await updateElementLocators(element.elementId, locators);
            setSaved(true);
            onSaved(updated);
        } catch (err) {
            setProblem(errorMessage(err));
        } finally {
            setSaving(false);
        }
    };

    const remove = async () => {
        setDeleteError(null);
        try {
            await deleteElement(element.elementId);
            setConfirming(false);
            onDeleted();
        } catch (err) {
            setDeleteError(errorMessage(err));
        }
    };

    return (
        <Box>
            <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
                <Typography variant="h6" component="h2" sx={{ flex: 1 }}>
                    {fullName}
                </Typography>
                {canDelete ? (
                    <Button color="error" variant="outlined" size="small" onClick={() => setConfirming(true)}>
                        Delete element
                    </Button>
                ) : null}
            </Stack>
            <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
                <Chip size="small" label={element.application} />
                <Chip size="small" variant="outlined" label={`Page ${element.page}`} />
            </Stack>

            <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                Locators
            </Typography>
            <LocatorListEditor
                locators={locators}
                onChange={(next) => {
                    setLocators(next);
                    setSaved(false);
                }}
                disabled={!canAuthor}
            />
            {problem ? (
                <Alert severity="error" sx={{ mt: 1 }}>
                    {problem}
                </Alert>
            ) : null}
            {saved ? (
                <Alert severity="success" sx={{ mt: 1 }}>
                    Saved. Every test that uses {fullName} uses these locators from its next run.
                </Alert>
            ) : null}
            {canAuthor ? (
                <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                    <Button variant="contained" size="small" disabled={!dirty || saving} onClick={save}>
                        Save locators
                    </Button>
                    <Button size="small" disabled={!dirty || saving} onClick={() => { setLocators(element.locators); setProblem(null); }}>
                        Revert
                    </Button>
                </Stack>
            ) : null}

            <Divider sx={{ my: 2 }} />
            <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                {usage.isLoading
                    ? 'Where it is used'
                    : users.length === 0
                      ? 'Not used by any automated test yet'
                      : `Used by ${users.length} ${users.length === 1 ? 'test' : 'tests'}`}
            </Typography>
            {usage.isLoading ? <CircularProgress size={20} aria-label="Loading where it is used" /> : null}
            {usage.isError ? <Alert severity="warning">{errorMessage(usage.error)}</Alert> : null}
            {users.length > 0 ? (
                <List dense disablePadding>
                    {users.map((u) => (
                        <ListItem key={u.testCaseId} disableGutters alignItems="flex-start">
                            <ListItemText
                                primary={`${u.testCaseId} · version ${u.version}`}
                                secondary={u.steps.map((s) => `Step ${s.index + 1}: ${describeStep(s.step)}`).join(' · ')}
                            />
                        </ListItem>
                    ))}
                </List>
            ) : null}

            <Dialog open={confirming} onClose={() => setConfirming(false)} aria-labelledby="delete-element-title">
                <DialogTitle id="delete-element-title">Delete {fullName}?</DialogTitle>
                <DialogContent>
                    <DialogContentText>
                        {usage.isLoading
                            ? 'Checking which tests use it…'
                            : usage.isError
                              ? 'Which tests use this element could not be checked, so tests may still use it. Their steps would fail with "not in the object repository" until it is created again.'
                              : users.length > 0
                                ? `${users.map((u) => u.testCaseId).join(', ')} ${users.length === 1 ? 'uses' : 'use'} this element. Their steps will fail with "not in the object repository" until it is created again.`
                                : 'No automated test uses this element.'}
                    </DialogContentText>
                    {deleteError ? (
                        <Alert severity="error" sx={{ mt: 1 }}>
                            {deleteError}
                        </Alert>
                    ) : null}
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setConfirming(false)}>Cancel</Button>
                    <Button color="error" variant="contained" onClick={remove} disabled={usage.isLoading}>
                        Delete
                    </Button>
                </DialogActions>
            </Dialog>
        </Box>
    );
}

export default ElementDetail;
