// AD-05: a stored test's step groups, fetched with the caller's token and
// expanded before the job is queued, so runners see plain steps.

const { collectGroups, expandGroups } = require('@srckube/automation-spec');

const FETCH_DEPTH = 4; // one past the deepest allowed nesting, so expandGroups can say "too deep"

/** { spec, groupVersions } or { error }. Throws DownstreamError when automationService cannot answer. */
async function withGroupsExpanded(req, spec, clients) {
  const groups = new Map();
  const versions = [];
  let wanted = collectGroups(spec);
  for (let depth = 0; depth < FETCH_DEPTH && wanted.length > 0; depth += 1) {
    const next = [];
    for (const id of wanted) {
      if (groups.has(id)) continue;
      const found = await clients.getGroupVersion(req, id);
      if (!found) continue;
      groups.set(id, found.group);
      versions.push({ sharedStepId: id, version: found.version });
      for (const inner of collectGroups(found.group)) if (!groups.has(inner) && !next.includes(inner)) next.push(inner);
    }
    wanted = next;
  }
  const out = expandGroups(spec, groups);
  if (out.errors.length > 0) return { error: out.errors[0] };
  return { spec: out.spec, groupVersions: versions };
}

module.exports = { withGroupsExpanded };
