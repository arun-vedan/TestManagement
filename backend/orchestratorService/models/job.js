const mongoose = require('mongoose');

// A queued test run (EX-05). A user queues it with a validated spec and a
// snapshot of what it needs (elements, env, one data row); a runner in the
// same project claims it, reports each step, and completes it.
//
// A job carries ${secret.*} references, never secret values (GV-02): the
// agent resolves them on its own machine.

const STATUSES = ['queued', 'running', 'passed', 'failed', 'cancelled', 'error'];
const FINISHED = ['passed', 'failed', 'cancelled', 'error'];

const errorSchema = new mongoose.Schema({ kind: { type: String }, message: { type: String } }, { _id: false });

const stepSchema = new mongoose.Schema(
  {
    index: { type: Number, required: true },
    keyword: { type: String, required: true },
    summary: { type: String, maxlength: 500 },
    status: { type: String, enum: ['passed', 'failed'], required: true },
    durationMs: { type: Number },
    error: { type: errorSchema, default: undefined }
  },
  { _id: false }
);

const namedValueSchema = new mongoose.Schema({ name: { type: String, required: true }, value: { type: String, default: '' } }, { _id: false });
const elementSchema = new mongoose.Schema(
  { name: { type: String, required: true }, locators: { type: mongoose.Schema.Types.Mixed, default: [] } },
  { _id: false }
);

const evidenceSchema = new mongoose.Schema(
  { kind: { type: String }, name: { type: String }, contentType: { type: String }, bytes: { type: Number } },
  { _id: false }
);

const jobSchema = new mongoose.Schema(
  {
    id: { type: Number },
    jobId: { type: String, index: true },
    // Tenant scope, required on every collection (NFR Multi-tenancy, GV-04).
    projectId: { type: Number, required: [true, 'Project Id is mandatory'], index: true },
    status: { type: String, enum: STATUSES, default: 'queued' },
    spec: { type: mongoose.Schema.Types.Mixed, required: true },
    // Lists, not maps: names such as Login.Email contain dots, which neither
    // the request sanitizer nor Mongo field names allow.
    // Ranked locators per element, snapshotted when the job was queued.
    elements: { type: [elementSchema], default: [] },
    env: { type: [namedValueSchema], default: [] },
    data: { type: [namedValueSchema], default: [] },
    browser: { type: String, enum: ['chromium', 'firefox', 'webkit'], default: 'chromium' },
    // PB-04: shown on screen or not, the page size and the language; absent = the runner's defaults.
    headed: { type: Boolean },
    viewport: { type: new mongoose.Schema({ width: { type: Number }, height: { type: Number } }, { _id: false }), default: undefined },
    locale: { type: String },
    // PB-06: one job per dataset row; the row number, its values, and the batch they share.
    batchId: { type: String, index: true },
    iterationIndex: { type: Number },
    iterationValues: { type: [namedValueSchema], default: undefined },
    // Set when the job was queued from a stored test (AD-11, RS-01): which
    // test case and which of its automation versions it runs. Absent on
    // jobs queued with an inline spec.
    testCaseId: { type: String },
    automationVersion: { type: Number },
    // AD-05: the version of each step group expanded into the spec.
    groupVersions: {
      type: [new mongoose.Schema({ sharedStepId: { type: String }, version: { type: Number } }, { _id: false })],
      default: undefined
    },
    // RS-01: where a stored test's result goes. testExecutionId names an
    // existing run (testPlanExecutionService's _id) whose row for this test
    // case the result fills; without it the result gets a run of its own.
    // The summary and the environment's numeric id are for that run row.
    testCaseSummary: { type: String },
    testExecutionId: { type: String },
    runName: { type: String },
    environmentNumericId: { type: Number },
    // RS-01 outbox: 'pending' once a stored-test job finishes, 'published' once
    // Redis accepted its automation-result event (lib/results.js). Absent on
    // inline jobs and on jobs cancelled before they ran: they record nothing.
    resultState: { type: String, enum: ['pending', 'published'] },
    resultPublishedAt: { type: Date },
    resultAttempts: { type: Number, default: 0 },
    // AM-16: the environment the job runs against, when one was picked, and
    // the names of its secrets the spec uses. Never a secret value: the runner
    // fetches those while the job runs.
    environmentId: { type: String },
    environmentName: { type: String },
    secretNames: { type: [String], default: [] },
    // Whether the environment was protected when the job was queued. If it is
    // protected later, the job was never checked for it: its secrets stay sealed.
    protectedAtQueue: { type: Boolean },
    // RC-01 / RC-05: 'record' jobs open a recorder on one runner the user
    // picked (targetRunnerId) and hand back what was recorded; they are never
    // a test result. Run jobs have no target: any capable runner may claim them.
    kind: { type: String, enum: ['run', 'record'], default: 'run' },
    targetRunnerId: { type: String, default: null },
    record: {
      type: new mongoose.Schema(
        // replaySteps (AD-05): the steps replayed first, groups expanded, when they used any.
        { application: { type: String }, url: { type: String }, insertAfter: { type: Number }, baseVersion: { type: Number }, replaySteps: { type: mongoose.Schema.Types.Mixed } },
        { _id: false }
      ),
      default: undefined
    },
    // The step sentences the recorder reported so far, for the live view.
    recordedLines: { type: [String], default: undefined },
    // The recorder's result: { spec, newElements, samples, notes, fragile }.
    // Lists throughout: element and column names never become keys.
    recording: { type: mongoose.Schema.Types.Mixed, default: undefined },
    stopRequested: { type: Boolean, default: false },
    // Derived on create, never taken from a request body (EX-07).
    requiredCapabilities: { type: [String], default: [] },
    runnerId: { type: String, default: null },
    steps: { type: [stepSchema], default: [] },
    error: { type: errorSchema, default: undefined },
    evidence: { type: [evidenceSchema], default: [] },
    cancelRequested: { type: Boolean, default: false },
    queuedAt: { type: Date },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    // Last sign of life from the runner; drives the stale-job rule.
    lastReportAt: { type: Date, default: null },
    createdBy: { type: String },
    updatedBy: { type: String }
  },
  {
    timestamps: true,
    toJSON: {
      transform(doc, ret) {
        delete ret.__v;
        return ret;
      }
    }
  }
);

jobSchema.index({ projectId: 1, jobId: 1 }, { unique: true });
jobSchema.index({ projectId: 1, status: 1, queuedAt: 1 });
jobSchema.index({ resultState: 1, finishedAt: 1 });

module.exports = mongoose.model('Job', jobSchema);
module.exports.STATUSES = STATUSES;
module.exports.FINISHED = FINISHED;
