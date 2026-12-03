const AppError = require('../utils/appError');
const { ERRORS } = require('../utils/messages');
const { verifyToken, readAuthCookie } = require('../utils/jwt');
const { findAuthUser } = require('../modules/users/users.service');
const { ROLES } = require('../constants');
// Loads the user from the database on every request, so deactivation, role changes
// and password changes take effect immediately (the token only proves who you are).
// Throws when the token is bad or the account can't be used. Shared by both middlewares below.
const loadUser = async (token) => {
  const payload = verifyToken(token);
  const user = await findAuthUser(payload.sub);
  if (!user) throw AppError.fromCode(ERRORS.UNAUTHENTICATED);
  if (!user.isActive) throw AppError.fromCode(ERRORS.ACCOUNT_DISABLED);

    // A password change raises tokenVersion, so tokens issued before it no longer match.
  // `?? 0` treats accounts and tokens from before this field existed as version 0.
  if ((payload.ver ?? 0) !== (user.tokenVersion ?? 0)) {
    throw AppError.fromCode(ERRORS.SESSION_EXPIRED);
  }
  return user;
};

const authenticate = async (req, res, next) => {
  const token = readAuthCookie(req);
  if (!token) throw AppError.fromCode(ERRORS.UNAUTHENTICATED);

  req.user = await loadUser(token);
  next();
};

// For public routes whose result can differ for admins (e.g. includeInactive on GET /products).
// A missing, expired or invalid cookie means "guest", never a 401, so a stale cookie can't
// break browsing. If the database is down the route's own query fails with a proper 500 next.
const optionalAuthenticate = async (req, res, next) => {
  const token = readAuthCookie(req);
  if (token) {
    try {
      req.user = await loadUser(token);
    } catch {
      // Treated as a guest.
    }
  }
  next();
};

// Restricts access to users with one of the specified roles. Roles are defined in the User model.
// Use after authenticate.
const requireRole =
  (...roles) =>
  (req, res, next) => {
    if (!roles.includes(req.user.role)) throw AppError.fromCode(ERRORS.FORBIDDEN);
    next();
  };

// One shared guard for every admin route. Express runs an array of middleware in order:
// first "must be logged in", then "must be an admin". Defined once here instead of in each router.
const adminOnly = [authenticate, requireRole(ROLES.ADMIN)];

module.exports = { authenticate, optionalAuthenticate, requireRole, adminOnly };