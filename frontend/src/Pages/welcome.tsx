import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    Alert,
    Box,
    Button,
    Checkbox,
    CircularProgress,
    FormControlLabel,
    Link,
    Paper,
    Stack,
    TextField,
    Typography
} from '@mui/material';
import keycloak from '../keycloak';
import { createOrganization, createProject, getOrganizations, Organization, Project } from '../api/projectApi';
import { seedSampleProject } from '../api/sampleProjectApi';
import { normaliseOrgKey, normaliseProjectKey, orgKeyFrom, projectKeyFrom, trimOrgKey } from '../utils/slugKey';

// First-run setup for someone who signed up on their own and belongs to no
// project (Home routes them here). One screen: name a workspace (an
// Organization, where they become org_admin) and a first project.

const randomSuffix = () => {
    let s = '';
    while (s.length < 4) s += Math.random().toString(36).slice(2);
    return s.slice(0, 4);
};

function defaultWorkspaceName(): string {
    const t: any = keycloak.tokenParsed;
    const first = t?.given_name || t?.preferred_username;
    if (!first) return '';
    return `${first}'s workspace`;
}

function isDuplicateKey(err: any): boolean {
    return err?.response?.status === 400 && String(err?.response?.data?.error ?? '').includes('Duplicate');
}

// A key field that follows its name until the user edits it by hand. Typed
// input is normalised per keystroke; `key` is the cleaned value that is sent.
function useAutoKey(name: string, derive: (n: string) => string, normalise: (r: string) => string, finalise: (r: string) => string) {
    const [override, setOverride] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const value = override ?? derive(name);
    return { value, key: finalise(value), setOverride: (r: string) => setOverride(normalise(r)), editing, setEditing };
}

export function Welcome() {
    const navigate = useNavigate();
    const sub = (keycloak.tokenParsed as any)?.sub;

    const [loading, setLoading] = useState(true);
    const [existingOrg, setExistingOrg] = useState<Organization | null>(null);
    // Kept across failed submits so a retry never creates a second org/project.
    const createdOrg = useRef<Organization | null>(null);
    const createdProject = useRef<Project | null>(null);

    const [orgName, setOrgName] = useState(defaultWorkspaceName);
    const [projectName, setProjectName] = useState('');
    const orgKey = useAutoKey(orgName, orgKeyFrom, normaliseOrgKey, trimOrgKey);
    const projKey = useAutoKey(projectName, projectKeyFrom, normaliseProjectKey, normaliseProjectKey);
    const [sample, setSample] = useState(false);

    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        let alive = true;
        getOrganizations()
            .then((orgs) => {
                if (!alive) return;
                // Only an org the caller administers is reusable: an org_member
                // cannot create projects the way an owner can.
                const mine = orgs.find((o) =>
                    o.members?.some((m) => m.userId === sub && m.role === 'org_admin')
                );
                if (mine) setExistingOrg(mine);
            })
            // Not fatal: fall through to creating a workspace as normal.
            // A failed lookup must not block setup: fall back to creating a new workspace.
            .catch(() => undefined)
            .finally(() => alive && setLoading(false));
        return () => {
            alive = false;
        };
    }, [sub]);

    const org = existingOrg ?? createdOrg.current;
    const showWorkspace = !org;
    const canSubmit = !busy && !loading && projectName.trim() !== '' && (!showWorkspace || (orgName.trim() !== '' && orgKey.key !== '')) &&
        projKey.key.length >= 2;

    async function ensureOrg(): Promise<Organization> {
        if (org) return org;
        const name = orgName.trim();
        try {
            createdOrg.current = await createOrganization({ name, key: orgKey.key });
        } catch (err) {
            if (!isDuplicateKey(err)) throw err;
            createdOrg.current = await createOrganization({ name, key: `${orgKey.key}-${randomSuffix()}` });
        }
        return createdOrg.current;
    }

    async function onSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (!canSubmit) return;
        setBusy(true);
        setError('');
        try {
            const o = await ensureOrg();
            if (!createdProject.current) {
                createdProject.current = await createProject({
                    name: projectName.trim(),
                    key: projKey.key,
                    organizationId: o._id
                });
            }
            const project = createdProject.current;
            if (sample) {
                await seedSampleProject(project.id, (p) => setProgress(`${p.step} (${p.done}/${p.total})`));
            }
            navigate(`/projects/${project.id}/dashboard`);
        } catch (err: any) {
            setError(err?.response?.data?.error || err?.message || 'Something went wrong. Please try again.');
            setBusy(false);
            setProgress('');
        }
    }

    const keyField = (
        label: string,
        k: ReturnType<typeof useAutoKey>,
        testId: string,
        hintId: string
    ) =>
        k.editing ? (
            <TextField
                size="small"
                label={`${label} key`}
                value={k.value}
                onChange={(e) => k.setOverride(e.target.value)}
                disabled={busy}
                inputProps={{ 'data-testid': testId }}
            />
        ) : (
            <Typography id={hintId} variant="caption" color="text.secondary">
                Key: {k.value}{' '}
                <Link
                    component="button"
                    type="button"
                    variant="caption"
                    aria-label={`Edit ${label.toLowerCase()} key`}
                    onClick={() => k.setEditing(true)}
                >
                    Edit key
                </Link>
            </Typography>
        );

    return (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8, px: 2 }}>
            <Paper sx={{ p: 4, maxWidth: 520, width: '100%' }}>
                <form onSubmit={onSubmit}>
                    <Stack spacing={2}>
                        <Typography variant="h5" component="h1">
                            Set up your workspace
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                            Name your workspace and your first project. You can change both later.
                        </Typography>

                        {error ? <Alert severity="error">{error}</Alert> : null}

                        {showWorkspace ? (
                            <Stack spacing={0.5}>
                                <TextField
                                    label="Workspace name"
                                    required
                                    value={orgName}
                                    inputProps={{ 'aria-describedby': orgKey.editing ? undefined : 'org-key-hint' }}
                                    onChange={(e) => setOrgName(e.target.value)}
                                    disabled={busy}
                                />
                                {keyField('Workspace', orgKey, 'org-key', 'org-key-hint')}
                            </Stack>
                        ) : (
                            <Typography variant="body2">
                                Creating a project in <strong>{org?.name}</strong>.
                            </Typography>
                        )}

                        <Stack spacing={0.5}>
                            <TextField
                                label="Project name"
                                required
                                value={projectName}
                                inputProps={{ 'aria-describedby': projKey.editing ? undefined : 'project-key-hint' }}
                                onChange={(e) => setProjectName(e.target.value)}
                                disabled={busy}
                            />
                            {keyField('Project', projKey, 'project-key', 'project-key-hint')}
                        </Stack>

                        <FormControlLabel
                            control={
                                <Checkbox
                                    checked={sample}
                                    onChange={(e) => setSample(e.target.checked)}
                                    disabled={busy}
                                />
                            }
                            label="Add sample data so I can look around"
                        />

                        {busy && progress ? (
                            <Stack direction="row" spacing={2} alignItems="center">
                                <CircularProgress size={16} />
                                <Typography variant="body2">{progress}</Typography>
                            </Stack>
                        ) : null}

                        <Button type="submit" variant="contained" disabled={!canSubmit}>
                            Create workspace
                        </Button>
                    </Stack>
                </form>
            </Paper>
        </Box>
    );
}

export default Welcome;
