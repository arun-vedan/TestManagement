// Automation orchestrator (AM-05, EX-05). The runner registry, the job queue
// (/api/v1/jobs, for people) and the agent protocol (/api/v1/agent, for
// runners). Schedules, environments and stored secrets come later.
//
// Wired the same way as automationService, in the same order: metrics and
// /healthz before session and auth, then Keycloak, the shared security stack,
// and the routes.

const express = require('express');
const dotenv = require('dotenv');
const morgan = require('morgan');
require('colors');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
const session = require('express-session');
const {
  errorHandler,
  initKeycloak,
  resolveSessionSecret,
  applyStandardSecurity,
  correlationId,
  createHealthzHandler,
  pingMongoConnection,
  createMetricsMiddleware,
  requireProjectScope,
  authorize,
  audit,
  getNextSequence
} = require('@srckube/service-core');
const connectDB = require('./config/db');
const Runner = require('./models/runner');
const Job = require('./models/job');
const { createRunnersRouter } = require('./routes/runners');
const { createJobsRouter } = require('./routes/jobs');
const { createAgentRouter } = require('./routes/agent');
const { createRequireRunner } = require('./middleware/requireRunner');
const { unlessPath } = require('./lib/unlessPath');
const { createClients } = require('./lib/clients');

dotenv.config({ path: './config/config.env' });

const keycloak = initKeycloak();
const memoryStore = new session.MemoryStore();

connectDB();

const app = express();
const metrics = createMetricsMiddleware('orchestratorService');

app.use(express.json());
app.use(cookieParser());
app.use(correlationId);
app.use(metrics.requestMetricsMiddleware);

// Unauthenticated, not routed through Kong for /metrics (see WP-061).
app.get('/healthz', createHealthzHandler('orchestratorService', {
  required: { mongo: () => pingMongoConnection(mongoose.connection) }
}));
app.get('/metrics', metrics.metricsHandler);

if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// Runners authenticate with their token, not a Keycloak session: skip the
// session and Keycloak middleware for them, or every long-poll would leave a
// new session in the memory store.
const AGENT_PATH = '/api/v1/agent';
const unlessAgent = (middleware) => unlessPath(AGENT_PATH, middleware);

app.use(
  unlessAgent(
    session({
      secret: resolveSessionSecret(),
      resave: false,
      saveUninitialized: true,
      store: memoryStore
    })
  )
);
app.use(unlessAgent(keycloak.middleware()));
applyStandardSecurity(app);

app.use(
  '/api/v1/runners',
  createRunnersRouter({
    protect: () => keycloak.protect(),
    scope: requireProjectScope,
    authorizeFn: authorize,
    Runner,
    nextSequence: () => getNextSequence(Runner.db, 'runner'),
    auditFn: audit
  })
);

app.use(
  '/api/v1/jobs',
  createJobsRouter({
    protect: () => keycloak.protect(),
    scope: requireProjectScope,
    authorizeFn: authorize,
    Job,
    nextSequence: () => getNextSequence(Job.db, 'job'),
    auditFn: audit,
    clients: createClients()
  })
);

app.use(AGENT_PATH, createAgentRouter({ requireRunner: createRequireRunner({ Runner }), Job }));

app.use(errorHandler);

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`orchestratorService running in ${process.env.NODE_ENV} mode on port ${PORT}`.yellow.bold);
});

process.on('unhandledRejection', (err) => {
  console.log(`Error: ${err.message}`.red);
});
