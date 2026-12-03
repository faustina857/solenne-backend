const env = require('./config/env');
const logger = require('./config/logger');
const { connectDb, disconnectDb } = require('./config/db');
const { startExpiryJob } = require('./modules/orders/orders.service');
const app = require('./app');

const SHUTDOWN_TIMEOUT_MS = 10 * 1000;
// Render's proxy reuses connections to us. Node closes an idle one after 5 seconds by default,
// so the proxy can send a request into a closed socket and the customer sees a 502.
// Staying above the proxy's idle time (Render's tutorial recommends 120 s) avoids that.
const KEEP_ALIVE_TIMEOUT_MS = 120 * 1000;
// Node needs headersTimeout above keepAliveTimeout, or it can still drop reused connections.
const HEADERS_TIMEOUT_MS = KEEP_ALIVE_TIMEOUT_MS + 1000;

// After one of these the process state can't be trusted. Log and exit; the host restarts it.
const crash = (label) => (err) => {
  logger.fatal({ err }, label);
  process.exit(1);
};

process.on('unhandledRejection', crash('Unhandled promise rejection'));
process.on('uncaughtException', crash('Uncaught exception'));

const shutdown = (server, stopExpiryJob, signal) => {
  logger.info({ signal }, 'Shutting down');

  // Safety net so a stuck connection can't keep the process alive forever.
  setTimeout(() => {
    logger.error('Shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  // Stop the schedule first so no new run starts while we close down.
  const expiryJobStopped = stopExpiryJob();

  // Stop accepting new requests, let in-flight ones finish, then close the database.
  server.close(async () => {
    await expiryJobStopped;
    await disconnectDb();
    logger.info('Shutdown complete');
    process.exit(0);
  });
  server.closeIdleConnections();
};

const start = async () => {
  await connectDb();
  const stopExpiryJob = startExpiryJob();
  const server = app.listen(env.port, (err) => {
    if (err) throw err;
    logger.info({ port: env.port, env: env.nodeEnv }, 'Solenne API listening');
  });
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;

  process.once('SIGTERM', () => shutdown(server, stopExpiryJob, 'SIGTERM'));
  process.once('SIGINT', () => shutdown(server, stopExpiryJob, 'SIGINT'));
};

start().catch(crash('Failed to start'));