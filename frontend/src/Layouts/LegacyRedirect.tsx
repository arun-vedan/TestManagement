import { Navigate, useLocation } from 'react-router-dom';

// WP-044 — every pre-re-platform flat path (/dashboard, /requirements,
// /testrepo, /testplan, /testexecution, /defects, /releases, /audit,
// /apikeys) renders one of these instead of its old page component. It
// redirects (client-side, via <Navigate replace>) to Home ("/"), which picks
// a project the user actually belongs to (or /welcome when they have none)
// and appends `next`, so an old bookmark still lands on the same content.
// The original query string is forwarded after `next` so deep-link params
// survive the hop. `replace` (not push) so the dead old URL isn't left in
// history for the back button to return to.
export interface LegacyRedirectProps {
    /** Path *within* a project, e.g. '/dashboard' or '/settings/apikeys'. */
    to: string;
}

export default function LegacyRedirect({ to }: LegacyRedirectProps) {
    const location = useLocation();
    const forwarded = location.search ? `&${location.search.replace(/^\?/, '')}` : '';
    return <Navigate to={`/?next=${encodeURIComponent(to)}${forwarded}`} replace />;
}
