const mongoose = require('mongoose');

// OR-01, OR-02 — an element of an application's page, with its locators in
// order of preference. A step names it "Page.Name" within the spec's
// application. The legacy `objectrepos` collection is separate and unchanged.

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const STRATEGIES = ['role', 'testId', 'label', 'text', 'css', 'xpath'];
const MAX_LOCATORS = 10;

const locatorSchema = new mongoose.Schema(
  {
    strategy: { type: String, enum: STRATEGIES, required: true },
    value: { type: String, required: true, minlength: 1 },
    name: { type: String }
  },
  { _id: false }
);

const elementSchema = new mongoose.Schema(
  {
    id: { type: Number, required: true },
    elementId: { type: String, required: true },
    projectId: { type: Number, required: true },
    application: { type: String, required: true, minlength: 1, maxlength: 100 },
    page: { type: String, required: true, match: NAME },
    name: { type: String, required: true, match: NAME },
    locators: {
      type: [locatorSchema],
      validate: { validator: (v) => v.length >= 1 && v.length <= MAX_LOCATORS, message: `locators must hold 1 to ${MAX_LOCATORS} entries` }
    },
    createdBy: { type: String },
    updatedBy: { type: String }
  },
  { timestamps: true }
);

elementSchema.index({ projectId: 1, application: 1, page: 1, name: 1 }, { unique: true });
elementSchema.index({ projectId: 1, elementId: 1 }, { unique: true });

const Element = mongoose.model('Element', elementSchema);
Element.NAME = NAME;
Element.STRATEGIES = STRATEGIES;
Element.MAX_LOCATORS = MAX_LOCATORS;

module.exports = Element;
