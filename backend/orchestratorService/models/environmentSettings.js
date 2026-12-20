const mongoose = require('mongoose');

// AM-16 / EX-03: what a run needs from an environment, kept by the
// orchestrator against a releaseService environment's id. The environment
// itself (name, URL) stays in releaseService.
//
// Secret values are sealed with service-core's encryptSecret (AES-256-GCM,
// context orchestrator:project:<p>:environment:<e>:secret:<name>) and never
// leave this service except to the runner executing a job (GV-02). toJSON
// drops them, so a response cannot carry one by accident.
//
// Names live in lists, not object keys: names may contain dots, and the
// security stack deletes dotted keys from request bodies.
//
// rev guards read-modify-write: every update filters on the rev it read and
// bumps it, so two people changing different secrets at once cannot lose one.

const namedValueSchema = new mongoose.Schema({ name: { type: String, required: true }, value: { type: String, default: '' } }, { _id: false });
const secretSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    value: { type: String, required: true },
    updatedAt: { type: Date },
    updatedBy: { type: String }
  },
  { _id: false }
);

const environmentSettingsSchema = new mongoose.Schema(
  {
    projectId: { type: Number, required: [true, 'Project Id is mandatory'], index: true },
    environmentId: { type: String, required: [true, 'environmentId is required'] },
    protected: { type: Boolean, default: false },
    // The environment's URL as it was when it was protected or last confirmed.
    // releaseService lets any writer change an environment's URL, so a
    // protected environment runs only while its URL still matches this.
    url: { type: String },
    variables: { type: [namedValueSchema], default: [] },
    secrets: { type: [secretSchema], default: [] },
    rev: { type: Number, default: 0 },
    createdBy: { type: String },
    updatedBy: { type: String }
  },
  {
    timestamps: true,
    toJSON: {
      transform(doc, ret) {
        delete ret._id;
        delete ret.__v;
        ret.secrets = (ret.secrets || []).map(({ name, updatedAt, updatedBy }) => ({ name, updatedAt, updatedBy }));
        return ret;
      }
    }
  }
);

environmentSettingsSchema.index({ projectId: 1, environmentId: 1 }, { unique: true });

module.exports = mongoose.model('EnvironmentSettings', environmentSettingsSchema);
