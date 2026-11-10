import { normaliseOrgKey, normaliseProjectKey, orgKeyFrom, projectKeyFrom, trimOrgKey } from './slugKey';

describe('slugKey', () => {
    it('orgKeyFrom slugs names', () => {
        expect(orgKeyFrom('Acme  QA!')).toBe('acme-qa');
        expect(orgKeyFrom('***')).toBe('workspace');
        expect(orgKeyFrom('a'.repeat(40))).toHaveLength(32);
    });
    it('projectKeyFrom takes initials or the first four letters', () => {
        expect(projectKeyFrom('Mobile Banking App')).toBe('MBA');
        expect(projectKeyFrom('Apollo')).toBe('APOL');
        expect(projectKeyFrom('!!!')).toBe('PRJ');
        expect(projectKeyFrom('A')).toBe('PRJ');
        expect(projectKeyFrom('One Two Three Four Five Six Seven')).toHaveLength(6);
    });
    it('normalises hand-typed keys', () => {
        expect(normaliseOrgKey('My  Org!!')).toBe('my-org-');
        expect(trimOrgKey('-my--org-')).toBe('my-org');
        expect(normaliseProjectKey('ab-cd!efghij')).toBe('ABCDEF');
    });
});
