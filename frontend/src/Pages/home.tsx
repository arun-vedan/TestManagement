import { useEffect, useRef, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Box, CircularProgress } from '@mui/material';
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

            let ids: number[] = [];
            try {
                const sub = keycloak.tokenParsed?.sub;
                if (sub) {
                    const projects = await getProjects();
                    ids = projects
                        .filter((p) => p.members.some((m) => m.userId === sub))
                        .map((p) => p.id);
                }
            } catch (err) {
                console.error('Project lookup failed', err);
            }

            if (ids.length === 0) {
                setTarget('/welcome');
                return;
            }
            const last = getLastProjectId();
            const id = last !== null && ids.includes(last) ? last : Math.min(...ids);
            setTarget(`/projects/${id}${next}${forwardedSearch}`);
        })();
        // next/forwardedSearch are read once, from the URL Home was mounted with.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (target) return <Navigate to={target} replace />;

    return (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}>
            <CircularProgress aria-label="Loading" />
        </Box>
    );
}

export default Home;
