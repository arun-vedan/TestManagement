// Remembers the project the user last worked in so Home can return them to it
// after login. localStorage can throw (private windows, blocked site data), and
// a missing preference must never break navigation, so every access is guarded.
const KEY = 'srckube.lastProjectId';

export function getLastProjectId(): number | null {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw === null) return null;
        const id = Number(raw);
        return Number.isInteger(id) && id > 0 ? id : null;
    } catch {
        return null;
    }
}

export function setLastProjectId(id: number): void {
    try {
        window.localStorage.setItem(KEY, String(id));
    } catch {
        // Best-effort only.
    }
}
