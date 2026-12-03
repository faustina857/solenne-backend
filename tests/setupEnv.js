// Runs before every test file and before any app code is loaded, because config/env.js
// reads process.env when it is first required.
// Each Jest worker gets its own database name, so test files can run in parallel.
const mongoUrl = new URL(process.env.TEST_MONGO_URI);
mongoUrl.pathname = `/solenne_test_${process.env.JEST_WORKER_ID}`;

// Every variable is set here on purpose, so a real key from your .env can never be used.
Object.assign(process.env, {
  PORT: '5000',
  MONGO_URI: mongoUrl.toString(),
  JWT_SECRET: 'test-secret-test-secret-test-secret-123',
  FRONTEND_URL: 'http://localhost:3000',
  ALLOWED_ORIGINS: 'http://localhost:3000',
  PAYSTACK_SECRET_KEY: 'sk_test_unit_tests',
  BREVO_API_KEY: 'test-brevo-key',
  EMAIL_FROM: 'noreply@example.com',
  EMAIL_FROM_NAME: 'Solenne',
  CLOUDINARY_CLOUD_NAME: 'testcloud',
  CLOUDINARY_API_KEY: 'test-key',
  CLOUDINARY_API_SECRET: 'test-secret',
});

// The suite makes hundreds of requests from one IP, which the real limits (for example 10
// registrations per 15 minutes) would block. The limiter itself is tested in auth.test.js.
jest.mock('../src/middleware/rateLimit', () => {
  const passThrough = (req, res, next) => next();
  return { createRateLimiter: () => passThrough, globalLimiter: passThrough };
});