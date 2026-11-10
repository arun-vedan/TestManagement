import { useCallback, useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
    Alert, Avatar, Box, Button, Chip, Link, Paper, Skeleton, Snackbar, Stack, TextField, ThemeProvider, Typography
} from '@mui/material';
import MainLayout from '../Components/Layout/MainLayout';
import theme from '../Theme/theme';
import keycloak from '../keycloak';
import { getMe, Me, updateMe } from '../api/userApi';

const capitalise = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const orgRoleLabel = (r: string) => (r === 'org_admin' ? 'Owner' : 'Member');

function initialsOf(me: Me): string {
    const i = `${me.firstName?.[0] ?? ''}${me.lastName?.[0] ?? ''}`.toUpperCase();
    return i || (me.username?.[0] ?? '?').toUpperCase();
}

const Profile = () => {
    const [me, setMe] = useState<Me | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [firstName, setFirstName] = useState('');
    const [lastName, setLastName] = useState('');
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);

    const apply = (m: Me) => {
        setMe(m);
        setFirstName(m.firstName ?? '');
        setLastName(m.lastName ?? '');
    };

    const load = useCallback(async () => {
        setLoading(true);
        setLoadError(false);
        try {
            apply(await getMe());
        } catch {
            setLoadError(true);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    const first = firstName.trim();
    const last = lastName.trim();
    // Both names are required (backend enforces 1-100 after trim too).
    const invalid = !first || !last;
    const dirty = !!me && (first !== (me.firstName ?? '') || last !== (me.lastName ?? ''));

    const onSave = async () => {
        setSaving(true);
        setSaveError(null);
        try {
            apply(await updateMe({ firstName: first, lastName: last }));
            setSaved(true);
            // Refresh the token so the navbar picks up the new name; a failed
            // refresh must not turn a successful save into an error.
            try { await keycloak.updateToken(-1); } catch { /* ignore */ }
        } catch (e: any) {
            setSaveError(e?.response?.data?.error || 'Could not update your profile');
        } finally {
            setSaving(false);
        }
    };

    const onCancel = () => {
        if (me) apply(me);
        setSaveError(null);
    };

    const knownOrgIds = new Set((me?.organizations ?? []).map((o) => o._id));
    const orphans = (me?.projects ?? []).filter((p) => !knownOrgIds.has(p.organizationId));

    const projectRow = (p: Me['projects'][number]) => (
        <Stack key={String(p.id)} direction="row" spacing={1} alignItems="center">
            <Link component={RouterLink} to={`/projects/${p.id}/dashboard`} underline="hover">
                {p.name} ({p.key})
            </Link>
            <Chip size="small" label={capitalise(p.role)} />
        </Stack>
    );

    return (
        <ThemeProvider theme={theme}>
            <MainLayout>
                <Stack mt={'10vh'} spacing={3} maxWidth={720} mx="auto" width="100%">
                    <Typography variant="h3" color={'primary.dark'}>Profile</Typography>

                    {loading && <Skeleton variant="rounded" height={320} data-testid="profile-skeleton" />}

                    {!loading && loadError && (
                        <Alert severity="error" action={<Button color="inherit" size="small" onClick={load}>Retry</Button>}>
                            Could not load your profile.
                        </Alert>
                    )}

                    {!loading && me && (
                        <>
                            <Paper variant="outlined" sx={{ p: 3 }}>
                                <Stack direction="row" spacing={2} alignItems="center">
                                    <Avatar sx={{ width: 64, height: 64, bgcolor: 'primary.main' }}>{initialsOf(me)}</Avatar>
                                    <Box>
                                        <Typography variant="h5">{`${me.firstName} ${me.lastName}`.trim() || me.username}</Typography>
                                        <Typography color="text.secondary">{me.email}</Typography>
                                    </Box>
                                </Stack>
                            </Paper>

                            <Paper variant="outlined" sx={{ p: 3 }}>
                                <Typography variant="h6" mb={2}>Details</Typography>
                                <Stack spacing={2}>
                                    {saveError && <Alert severity="error">{saveError}</Alert>}
                                    <TextField
                                        label="First name" required value={firstName}
                                        onChange={(e) => setFirstName(e.target.value)}
                                        error={!first} helperText={!first ? 'First name is required' : ' '}
                                        inputProps={{ maxLength: 100 }}
                                    />
                                    <TextField
                                        label="Last name" required value={lastName}
                                        onChange={(e) => setLastName(e.target.value)}
                                        error={!last} helperText={!last ? 'Last name is required' : ' '}
                                        inputProps={{ maxLength: 100 }}
                                    />
                                    <TextField
                                        label="Email" value={me.email}
                                        inputProps={{ readOnly: true }}
                                        helperText="Used to match project invitations"
                                    />
                                    <Stack direction="row" spacing={1} alignItems="center">
                                        <Button variant="contained" onClick={onSave} disabled={!dirty || invalid || saving}>Save</Button>
                                        <Button onClick={onCancel} disabled={!dirty || saving}>Cancel</Button>
                                        <Box flexGrow={1} />
                                        <Link href={keycloak.createAccountUrl()} underline="hover">Change password</Link>
                                    </Stack>
                                </Stack>
                            </Paper>

                            <Paper variant="outlined" sx={{ p: 3 }}>
                                <Typography variant="h6" mb={2}>Workspaces &amp; projects</Typography>
                                <Stack spacing={2}>
                                    {me.organizations.length === 0 && orphans.length === 0 && (
                                        <Typography color="text.secondary">You are not a member of any workspace yet.</Typography>
                                    )}
                                    {me.organizations.map((o) => (
                                        <Box key={o._id}>
                                            <Stack direction="row" spacing={1} alignItems="center">
                                                <Typography fontWeight={600}>{o.name}</Typography>
                                                <Chip size="small" color="primary" label={orgRoleLabel(o.role)} />
                                            </Stack>
                                            <Stack spacing={0.5} pl={2} mt={0.5}>
                                                {me.projects.filter((p) => p.organizationId === o._id).map(projectRow)}
                                            </Stack>
                                        </Box>
                                    ))}
                                    {orphans.length > 0 && (
                                        <Box>
                                            <Typography fontWeight={600}>Other projects</Typography>
                                            <Stack spacing={0.5} pl={2} mt={0.5}>{orphans.map(projectRow)}</Stack>
                                        </Box>
                                    )}
                                </Stack>
                            </Paper>
                        </>
                    )}
                </Stack>
                <Snackbar open={saved} autoHideDuration={4000} onClose={() => setSaved(false)}>
                    <Alert severity="success" onClose={() => setSaved(false)}>Profile updated</Alert>
                </Snackbar>
            </MainLayout>
        </ThemeProvider>
    );
};
export default Profile;
