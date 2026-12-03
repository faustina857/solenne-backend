const { MongoMemoryReplSet } = require('mongodb-memory-server');

// Runs once before all test files. Transactions (stock reservation) only work on a
// replica set, so the test database is a one-node replica set. wiredTiger is the storage
// engine that supports transactions.
module.exports = async () => {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  // globalSetup and globalTeardown share this process, so a global carries the handle across.
  globalThis.__REPL_SET__ = replSet;
  // Environment variables set here are inherited by the test workers started afterwards.
  process.env.TEST_MONGO_URI = replSet.getUri();
};