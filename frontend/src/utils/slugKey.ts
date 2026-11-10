// Default keys for the first-run /welcome form. Users can still edit them;
// these only have to be valid and unsurprising.

/** Lowercase slug, runs of non-[a-z0-9] collapsed to "-", max 32 chars. */
export function orgKeyFrom(name: string): string {
    const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 32)
        // Trim after slicing so a cut landing on a "-" leaves no trailing dash.
        .replace(/^-+|-+$/g, '');
    return slug || 'workspace';
}

/** Initials of the words, or the first 4 letters of a single word; 2-6 chars. */
export function projectKeyFrom(name: string): string {
    const words = name.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
    const key = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 6) : (words[0] ?? '').slice(0, 4);
    return key.length >= 2 ? key : 'PRJ';
}
