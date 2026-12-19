// Automation orchestrator (AM-05). Phase 0 is the skeleton: the runner
// registry behind the standard service-core stack. The job queue on Redis,
// capability routing, the runner WebSocket, schedules and secrets are AM-16.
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
const { createRunnersRouter } = require('./routes/runners');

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

app.use(
  session({
    secret: resolveSessionSecret(),
    resave: false,
    saveUninitialized: true,
    store: memoryStore
  })
);
app.use(keycloak.middleware());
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

app.use(errorHandler);

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`orchestratorService running in ${process.env.NODE_ENV} mode on port ${PORT}`.yellow.bold);
});

process.on('unhandledRejection', (err) => {
  console.log(`Error: ${err.message}`.red);
});
