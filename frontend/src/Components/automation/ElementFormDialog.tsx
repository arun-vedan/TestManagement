import { useEffect, useMemo, useState } from 'react';
import { Alert, Autocomplete, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField } from '@mui/material';
import { Element, Locator, createElement, errorMessage } from '../../api/automationApi';
import { checkElementForm, ElementFormErrors } from '../../automation/elements';
import { LocatorListEditor } from './LocatorListEditor';

// OR-01/OR-02: create an element by hand. Used by the object repository screen
// and by the step editor ("New element"), which passes its application.

export interface ElementFormDialogProps {
    open: boolean;
    /** All known elements, for the application and page suggestions. */
    elements: Element[];
    /** Fixes the application (the step editor's). */
    application?: string;
    /** Prefills the page. */
    page?: string;
    onCreated: (element: Element) => void;
    onClose: () => void;
}

const START: Locator[] = [{ strategy: 'testId', value: '' }];

export function ElementFormDialog({ open, elements, application: fixedApp, page: startPage, onCreated, onClose }: ElementFormDialogProps): JSX.Element {
    const [application, setApplication] = useState(fixedApp ?? '');
    const [page, setPage] = useState(startPage ?? '');
    const [name, setName] = useState('');
    const [locators, setLocators] = useState<Locator[]>(START);
    const [errors, setErrors] = useState<ElementFormErrors>({});
    const [serverError, setServerError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!open) return;
        setApplication(fixedApp ?? '');
        setPage(startPage ?? '');
        setName('');
        setLocators(START);
        setErrors({});
        setServerError(null);
    }, [open, fixedApp, startPage]);

    const applications = useMemo(() => Array.from(new Set(elements.map((e) => e.application))).sort(), [elements]);
    const pages = useMemo(() => Array.from(new Set(elements.filter((e) => e.application === application).map((e) => e.page))).sort(), [elements, application]);

    const submit = async () => {
        const form = { application: application.trim(), page, name, locators };
        const found = checkElementForm(form);
        setErrors(found);
        setServerError(null);
        if (Object.keys(found).length > 0) return;
        setSaving(true);
        try {
            const created = await createElement(form);
            onCreated(created);
        } catch (err) {
            setServerError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog open={open} onClose={(_e, reason) => (reason === 'backdropClick' ? undefined : onClose())} maxWidth="md" fullWidth aria-labelledby="element-form-title">
            <DialogTitle id="element-form-title">New element</DialogTitle>
            <DialogContent>
                <Stack spacing={2} sx={{ mt: 1 }}>
                    {serverError ? <Alert severity="error">{serverError}</Alert> : null}
                    <Autocomplete
                        freeSolo
                        disabled={Boolean(fixedApp)}
                        options={applications}
                        inputValue={application}
                        onInputChange={(_e, v) => setApplication(v)}
                        renderInput={(params) => (
                            <TextField {...params} size="small" label="Application" error={Boolean(errors.application)} helperText={errors.application ?? 'The application under test, e.g. shop'} />
                        )}
                    />
                    <Stack direction="row" spacing={2}>
                        <Autocomplete
                            freeSolo
                            options={pages}
                            inputValue={page}
                            onInputChange={(_e, v) => setPage(v)}
                            sx={{ flex: 1 }}
                            renderInput={(params) => (
                                <TextField {...params} size="small" label="Page" error={Boolean(errors.page)} helperText={errors.page ?? 'Where it is, e.g. Login'} />
                            )}
                        />
                        <TextField
                            size="small"
                            label="Name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            error={Boolean(errors.name)}
                            helperText={errors.name ?? 'What it is, e.g. SignIn'}
                            sx={{ flex: 1 }}
                        />
                    </Stack>
                    <LocatorListEditor locators={locators} onChange={setLocators} error={errors.locators} />
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Cancel</Button>
                <Button variant="contained" onClick={submit} disabled={saving}>
                    Create element
                </Button>
            </DialogActions>
        </Dialog>
    );
}

export default ElementFormDialog;
