const path = require('path');
const express = require('express');
const dotenv = require('dotenv');
const morgan = require('morgan');
const colors = require('colors');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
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
const session = require('express-session');
const keycloak = initKeycloak()
const memoryStore = new session.MemoryStore();
// Load env vars
dotenv.config({ path: './config/config.env' });

// Connect to database
connectDB();

// Route files


const automation = require('./routes/objectrepo')
const Element = require('./models/element')
const { createElementsRouter, ELEMENTS_PATH, XSS_EXEMPT_PATHS } = require('./routes/elements')

const app = express();

// WP-061 -- shared Prometheus instrumentation (mounted below, before routers).
const metrics = createMetricsMiddleware('objectRepoService');

// Body parser
app.use(express.json());

// Cookie parser
app.use(cookieParser());

// Correlation ID -- must run before routes so every handler/log line for
// this request can include it (Sprint 1.1 pattern, WP-061 verification pass).
app.use(correlationId);

// WP-061 -- request metrics for every route (mounted before routers so it
// observes every request, matched or not).
app.use(metrics.requestMetricsMiddleware);

// WP-061 -- /healthz (unauthenticated, genuinely pings Mongo -- see
// service-core/health.js) and /metrics (prom-client, NOT routed through
// Kong -- see EXECUTION_LOG.md's WP-061 entry). Mounted here, before
// session/keycloak/applyStandardSecurity, so neither depends on auth
// machinery, rate limiting, or CORS.
app.get('/healthz', createHealthzHandler('objectRepoService', {
  required: { mongo: () => pingMongoConnection(mongoose.connection) }
}));
app.get('/metrics', metrics.metricsHandler);

// Dev logging middleware
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}
app.use(
  session({
    secret: resolveSessionSecret(),
    resave: false,
    saveUninitialized: true,
    store: memoryStore,
  })
);

app.use(keycloak.middleware());

// Standard security middleware stack (fileupload, mongoSanitize, helmet, xss,
// rate limiting, hpp, cors) — extracted to shared/service-core in Sprint 1.1.
// Only ELEMENTS_PATH skips xss-clean (2026-12-19 owner decision).
applyStandardSecurity(app, { xssExemptPaths: XSS_EXEMPT_PATHS });

// Set static folder
app.use(express.static(path.join(__dirname, 'public')));

// Mount routers
// OR-01..03 — elements, mounted ahead of the legacy router so /elements never
// reaches its /:id routes.
app.use(ELEMENTS_PATH, createElementsRouter({
  protect: () => keycloak.protect(),
  scope: requireProjectScope,
  authorizeFn: authorize,
  Element,
  nextSequence: () => getNextSequence(Element.db, 'element'),
  auditFn: audit
}))
app.use('/api/v1/objectrepo',automation)



app.use(errorHandler);

const PORT = process.env.PORT || 3000;

const server = app.listen(
  PORT,
  console.log(
    `Server running in ${process.env.NODE_ENV} mode on port ${PORT}`.yellow.bold
  )
);

// Handle unhandled promise rejections
process.on('unhandledRejection', (err, promise) => {
  console.log(`Error: ${err.message}`.red);
  // Close server & exit process
  // server.close(() => process.exit(1));
});
