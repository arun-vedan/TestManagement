const Organization = require('../models/Organization');

// Adds userId to an organization as org_member if they are not already in it.
//
// GET /api/v1/projects is organization-scoped, so project membership alone
// leaves a person with an empty project list. Callers that put someone into a
// project (invite acceptance, self-signup) use this to put them in its org too.
//
// One conditional updateOne rather than find-then-save: two concurrent calls
// for the same user cannot both pass the `$ne` filter, so the member is never
// duplicated. An existing entry is left alone entirely, which is what keeps an
// org_admin from being demoted by a later low-privilege join.
//
// Returns true only when this call added the member.
async function ensureOrgMember(organizationId, userId) {
  const result = await Organization.updateOne(
    { _id: organizationId, 'members.userId': { $ne: userId } },
    { $push: { members: { userId, role: 'org_member' } } }
  );
  return (result.modifiedCount ?? result.nModified ?? 0) > 0;
}

module.exports = { ensureOrgMember };
