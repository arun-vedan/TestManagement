import { useEffect, useRef, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, CircularProgress } from '@mui/material';
import { claimInvites, getProjects } from '../api/projectApi';
import keycloak from '../keycloak';
import { getLastProjectId } from '../lastProject';

// The "/" route: decides where a signed-in user belongs instead of assuming
// project 1 (which sent every new user to a "not a member" dashboard).
//
// Claim first, then list: an invite addressed to this user's email must turn
// into a membership before we look for projects, or a brand-new invitee would
// be told they have none. A failed claim is logged and ignored -- it must not
// strand a user who already has projects.
//
// getProjects() returns every project in the caller's organizations, members
// or not, so we filter by membership ourselves.
//
// Runs once per mount (ref guard), like acceptInvite.tsx: StrictMode's second
// effect pass would otherwise fire a second claim.
export function Home() {
    const [params] = useSearchParams();
    const started = useRef(false);
    const [target, setTarget] = useState<string | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);

    // `next` is the in-project path (e.g. /settings/members); any other query
    // params belong to the original URL and ride along after it.
    const rawNext = params.get('next');
    const next = rawNext && rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/dashboard';
    const forwarded = new URLSearchParams(params);
    forwarded.delete('next');
    const forwardedSearch = forwarded.toString() ? `?${forwarded.toString()}` : '';

    useEffect(() => {
        if (started.current) return;
        started.current = true;

        (async () => {
            try {
                await claimInvites();
            } catch (err) {
                console.error('Invite claim failed', err);
            }
            await resolveProjects();
        })();
        // next/forwardedSearch are read once, from the URL Home was mounted with.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // A failed lookup is NOT "no projects": sending an existing member to
    // /welcome on a transient error would look like they lost their workspace.
    // Show an error with a retry instead (claim need not re-run).
    async function resolveProjects() {
        setLoadFailed(false);
        let projects;
        try {
            projects = await getProjects();
        } catch (err) {
            console.error('Project lookup failed', err);
            setLoadFailed(true);
            return;
        }
        const sub = keycloak.tokenParsed?.sub;
        const ids = sub
            ? projects
                  // The list includes ARCHIVED projects (DELETE only archives), and
                  // landing someone on a deleted project is worse than /welcome.
                  .filter((p) => p.status !== 'archived' && p.members.some((m) => m.userId === sub))
                  .map((p) => p.id)
            : [];
        if (ids.length === 0) {
            setTarget('/welcome');
            return;
        }
        const last = getLastProjectId();
        const id = last !== null && ids.includes(last) ? last : Math.min(...ids);
        setTarget(`/projects/${id}${next}${forwardedSearch}`);
    }

    if (target) return <Navigate to={target} replace />;

    if (loadFailed) {
        return (
            <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8, px: 2 }}>
                <Alert
                    severity="error"
                    action={
                        <Button color="inherit" size="small" onClick={() => void resolveProjects()}>
                            Try again
                        </Button>
                    }
                >
                    We couldn't load your projects.
                </Alert>
            </Box>
        );
    }

    return (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}>
            <CircularProgress aria-label="Loading" />
        </Box>
    );
}

export default Home;
