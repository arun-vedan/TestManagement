const mongoose = require('mongoose');

// A registered runner (AM-05, EX-05). Every authenticated agent request
// (middleware/requireRunner.js) sets status online and moves lastSeenAt.
//
// The registration token is shown once, at registration, and stored only as
// a SHA-256 hash. The hash is select:false and stripped from toJSON, so no
// read path can return it by accident.

const CAPABILITY_RE = /^[a-z0-9][a-z0-9:._-]*$/;
const MAX_CAPABILITIES = 32;

const runnerSchema = new mongoose.Schema(
  {
    id: { type: Number },
    runnerId: { type: String, index: true },
    // Tenant scope, required on every collection (NFR Multi-tenancy, GV-04).
    projectId: { type: Number, required: [true, 'Project Id is mandatory'], index: true },
    name: {
      type: String,
      required: [true, 'Name is mandatory'],
      trim: true,
      maxlength: [100, 'Name can not be more than 100 characters']
    },
    kind: {
      type: String,
      required: [true, 'Kind is mandatory'],
      enum: { values: ['local', 'self-hosted'], message: 'Kind must be local or self-hosted' }
    },
    // Routing tags such as browser:chromium, os:windows (EX-07).
    capabilities: {
      type: [{ type: String, match: [CAPABILITY_RE, 'Capability "{VALUE}" must be lower-case letters, digits and : . _ -'] }],
      default: [],
      validate: { validator: (v) => v.length <= MAX_CAPABILITIES, message: `At most ${MAX_CAPABILITIES} capabilities` }
    },
    // RC-01: registered by someone without manage_runners, for their own
    // computer. It takes only its owner's record jobs, never a run job.
    personal: { type: Boolean, default: false },
    tokenHash: { type: String, required: true, select: false },
    // Enough of the token for a person to tell two runners apart; useless to an attacker.
    tokenPrefix: { type: String, required: true },
    status: { type: String, enum: ['registered', 'online', 'offline'], default: 'registered' },
    lastSeenAt: { type: Date, default: null },
    createdBy: { type: String },
    updatedBy: { type: String }
  },
  {
    timestamps: true,
    toJSON: {
      transform(doc, ret) {
        delete ret.tokenHash;
        delete ret.__v;
        return ret;
      }
    }
  }
);

runnerSchema.index({ projectId: 1, runnerId: 1 }, { unique: true });
// The agent authenticates by token on every request (EX-05): keep that lookup indexed.
runnerSchema.index({ tokenHash: 1 });

module.exports = mongoose.model('Runner', runnerSchema);
module.exports.CAPABILITY_RE = CAPABILITY_RE;
