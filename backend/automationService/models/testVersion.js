const mongoose = require('mongoose');

// AD-01, AD-11 — one saved version of a test case's automated test. Versions
// are never changed after they are saved; each save inserts the next one. The
// unique index makes two saves unable to both become version n. The legacy
// Gherkin `automations` collection is separate and unchanged.

const testVersionSchema = new mongoose.Schema(
  {
    projectId: { type: Number, required: true },
    testCaseId: { type: String, required: true, match: /^TC-[0-9]+$/ },
    version: { type: Number, required: true, min: 1 },
    // The test case's version in testRepoService when this was saved.
    testCaseVersion: { type: Number, required: true },
    application: { type: String, required: true },
    spec: { type: mongoose.Schema.Types.Mixed, required: true },
    // The element names the spec uses, for where-used (OR-03).
    elementRefs: { type: [String], default: [] },
    createdBy: { type: String, required: true }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

testVersionSchema.index({ projectId: 1, testCaseId: 1, version: 1 }, { unique: true });
testVersionSchema.index({ projectId: 1, application: 1, elementRefs: 1 });

module.exports = mongoose.model('TestVersion', testVersionSchema);
