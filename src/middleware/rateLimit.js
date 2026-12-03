const { rateLimit } = require('express-rate-limit');
const AppError = require('../utils/appError');
const { ERRORS } = require('../utils/messages');
const GLOBAL_RATE_LIMIT = Object.freeze({ windowMs: 60 * 1000, limit: 100 });

// skipSuccessfulRequests: when true, requests that end in a success (status below 400)
// are not counted. Login uses it so only wrong passwords use up the allowance.
const createRateLimiter = ({ windowMs, limit, keyGenerator, skipSuccessfulRequests = false }) =>
  rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests,
    ...(keyGenerator && { keyGenerator }),
    standardHeaders: true,
    legacyHeaders: false,
    // The library sets Retry-After itself. Passing the error on keeps the standard error format.
    handler: (req, res, next) => next(AppError.fromCode(ERRORS.RATE_LIMITED)),
  });

const globalLimiter = createRateLimiter(GLOBAL_RATE_LIMIT);

module.exports = { createRateLimiter, globalLimiter };