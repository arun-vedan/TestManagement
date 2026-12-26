import { useMemo, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Chip, CircularProgress, List, ListItem, ListItemButton, ListItemText, ListSubheader, Paper, Stack, TextField, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { Element, errorMessage, getUsageCounts, listElements } from '../../api/automationApi';
import { groupElements } from '../../automation/elements';
import { getCurrentProjectId } from '../../currentProject';
import { usePermissions } from '../../Hooks/usePermissions';
import { ElementDetail } from './ElementDetail';
import { ElementFormDialog } from './ElementFormDialog';

// OR-01..OR-03: the object repository. Left, applications → pages → elements
// with how many tests use each; right, the chosen element. Creating needs
// author_automation, deleting needs delete (the server's rules).

const matches = (e: Element, text: string) => {
    const q = text.trim().toLowerCase();
    return !q || [e.application, e.page, e.name, `${e.page}.${e.name}`].some((s) => s.toLowerCase().includes(q));
};

export function ObjectRepositoryView(): JSX.Element {
    const projectId = getCurrentProjectId();
    const queryClient = useQueryClient();
    const { can } = usePermissions();
    const canAuthor = can('author_automation');
    const canDelete = can('delete');
    const [filter, setFilter] = useState('');
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);

    const elementsKey = ['automation', projectId, 'elements'];
    const elementsQuery = useQuery({ queryKey: elementsKey, queryFn: () => listElements() });
    const elements = useMemo(() => elementsQuery.data ?? [], [elementsQuery.data]);
    const groups = useMemo(() => groupElements(elements.filter((e) => matches(e, filter))), [elements, filter]);
    const applications = useMemo(() => Array.from(new Set(elements.map((e) => e.application))).sort(), [elements]);

    const countQueries = useQueries({
        queries: applications.map((application) => ({
            queryKey: ['automation', projectId, 'usage-counts', application],
            queryFn: () => getUsageCounts(application),
            staleTime: 30_000
        }))
    });
    const counts = useMemo(() => {
        const m = new Map<string, number>();
        applications.forEach((application, i) => {
            for (const row of countQueries[i]?.data ?? []) m.set(`${application}\u0000${row.element}`, row.tests);
        });
        return m;
    }, [applications, countQueries]);

    const selected = elements.find((e) => e.elementId === selectedId) ?? null;
    const reload = () => {
        queryClient.invalidateQueries({ queryKey: elementsKey });
        queryClient.invalidateQueries({ queryKey: ['automation', projectId, 'usage-counts'] });
    };

    return (
        <Box sx={{ p: 3 }}>
            <Stack direction="row" alignItems="center" spacing={2} sx={{ mb: 2 }}>
                <Box sx={{ flex: 1 }}>
                    <Typography variant="h5" component="h1">
                        Object repository
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                        The elements automated tests act on, by application and page.
                    </Typography>
                </Box>
                {canAuthor ? (
                    <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreating(true)}>
                        New element
                    </Button>
                ) : null}
            </Stack>

            {elementsQuery.isError ? <Alert severity="error">{errorMessage(elementsQuery.error)}</Alert> : null}
            {elementsQuery.isLoading ? <CircularProgress aria-label="Loading elements" /> : null}

            {elementsQuery.isSuccess && elements.length === 0 ? (
                <Alert severity="info">
                    No elements yet. Elements are added when you record a test with the srckube recorder, or by hand with New element.
                </Alert>
            ) : null}

            {elements.length > 0 ? (
                <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} alignItems="flex-start">
                    <Paper variant="outlined" sx={{ width: { xs: '100%', md: 320 }, flexShrink: 0 }}>
                        <Box sx={{ p: 1 }}>
                            <TextField size="small" fullWidth label="Filter elements" value={filter} onChange={(e) => setFilter(e.target.value)} />
                        </Box>
                        <Box component="nav" aria-label="Elements by application and page" sx={{ maxHeight: '70vh', overflow: 'auto' }}>
                            {groups.length === 0 ? (
                                <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
                                    No element matches.
                                </Typography>
                            ) : null}
                            {groups.map((app) => (
                                <List key={app.application} dense disablePadding subheader={<ListSubheader component="li" sx={{ fontWeight: 600 }}>{app.application}</ListSubheader>}>
                                    {app.pages.map((page) => (
                                        <Box key={page.page} component="li" sx={{ listStyle: 'none' }}>
                                            <Typography variant="caption" color="text.secondary" sx={{ pl: 2, display: 'block' }}>
                                                {page.page}
                                            </Typography>
                                            <List dense disablePadding>
                                                {page.elements.map((e) => {
                                                    const n = counts.get(`${e.application}\u0000${e.page}.${e.name}`);
                                                    return (
                                                        <ListItem key={e.elementId} disablePadding>
                                                            <ListItemButton selected={e.elementId === selectedId} onClick={() => setSelectedId(e.elementId)} sx={{ pl: 4 }}>
                                                                <ListItemText primary={e.name} />
                                                                {n ? <Chip size="small" variant="outlined" label={`${n} ${n === 1 ? 'test' : 'tests'}`} /> : null}
                                                            </ListItemButton>
                                                        </ListItem>
                                                    );
                                                })}
                                            </List>
                                        </Box>
                                    ))}
                                </List>
                            ))}
                        </Box>
                    </Paper>
                    <Paper variant="outlined" sx={{ flex: 1, p: 2, minWidth: 0, width: '100%' }}>
                        {selected ? (
                            <ElementDetail
                                key={selected.elementId}
                                element={selected}
                                canAuthor={canAuthor}
                                canDelete={canDelete}
                                onSaved={(updated) => {
                                    queryClient.setQueryData<Element[]>(elementsKey, (old) => (old ?? []).map((e) => (e.elementId === updated.elementId ? updated : e)));
                                }}
                                onDeleted={() => {
                                    setSelectedId(null);
                                    reload();
                                }}
                            />
                        ) : (
                            <Typography color="text.secondary">Choose an element to see its locators and the tests that use it.</Typography>
                        )}
                    </Paper>
                </Stack>
            ) : null}

            <ElementFormDialog
                open={creating}
                elements={elements}
                onClose={() => setCreating(false)}
                onCreated={(created) => {
                    setCreating(false);
                    queryClient.setQueryData<Element[]>(elementsKey, (old) => [...(old ?? []), created]);
                    setSelectedId(created.elementId);
                    reload();
                }}
            />
        </Box>
    );
}

export default ObjectRepositoryView;
