const mongoose = require('mongoose');

// AD-05 — one saved version of a step group: the automation of shared step
// SS-n. Versions never change once saved; the unique index makes two saves
// unable to both become version n. Tests use a group with { useGroup }.

const groupVersionSchema = new mongoose.Schema(
  {
    projectId: { type: Number, required: true },
    sharedStepId: { type: String, required: true, match: /^SS-[0-9]+$/ },
    version: { type: Number, required: true, min: 1 },
    // The shared step's title when this was saved, for pickers.
    title: { type: String },
    application: { type: String, required: true },
    params: { type: [String], default: [] },
    // The group document: { spec, group, application, params, steps }.
    group: { type: mongoose.Schema.Types.Mixed, required: true },
    elementRefs: { type: [String], default: [] },
    createdBy: { type: String, required: true }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

groupVersionSchema.index({ projectId: 1, sharedStepId: 1, version: 1 }, { unique: true });

module.exports = mongoose.model('GroupVersion', groupVersionSchema);
