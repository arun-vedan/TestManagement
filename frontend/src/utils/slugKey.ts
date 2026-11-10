// Default keys for the first-run /welcome form. Users can still edit them;
// these only have to be valid and unsurprising.

/** Per-keystroke org key cleanup: [a-z0-9-] only, dashes collapsed, max 32. Edge dashes are kept so typing "my-org" works. */
export function normaliseOrgKey(raw: string): string {
    return raw
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/-{2,}/g, '-')
        .slice(0, 32);
}

/** Submit-time org key: normalised, edge dashes trimmed (may be empty). */
export function trimOrgKey(raw: string): string {
    return normaliseOrgKey(raw).replace(/^-+|-+$/g, '');
}

/** Lowercase slug, runs of non-[a-z0-9] collapsed to "-", max 32 chars. */
export function orgKeyFrom(name: string): string {
    return trimOrgKey(name) || 'workspace';
}

/** Project key cleanup: uppercase [A-Z0-9] only, max 6. */
export function normaliseProjectKey(raw: string): string {
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

/** Initials of the words, or the first 4 letters of a single word; 2-6 chars. */
export function projectKeyFrom(name: string): string {
    const words = name.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
    const key = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 6) : (words[0] ?? '').slice(0, 4);
    return key.length >= 2 ? key : 'PRJ';
}
