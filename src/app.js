const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const env = require('./config/env');
const { globalLimiter } = require('./middleware/rateLimit');
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');
const {sendSuccess} = require('./utils/sendResponse')
const authRoutes = require('./modules/auth/auth.routes');
const usersRoutes = require('./modules/users/users.routes');
const categoriesRoutes = require('./modules/categories/categories.routes');
const productsRoutes = require('./modules/products/products.routes');
const deliveryRoutes = require('./modules/delivery/delivery.routes')
const cartRoutes = require('./modules/cart/cart.routes');
const wishlistRoutes = require('./modules/wishlist/wishlist.routes');
const ordersRoutes = require('./modules/orders/orders.routes');
const paymentsRoutes = require('./modules/payments/payments.routes');
const { webhook } = require('./modules/payments/payments.controller');
const adminRoutes = require('./modules/admin/admin.routes');
const uploadsRoutes = require('./modules/uploads/uploads.routes');

const JSON_BODY_LIMIT = '100kb';
const API_PREFIX = '/api/solenne/v1';
const HEALTH_PATH = `${API_PREFIX}/health`;

const corsOptions = {
  // No Origin header means a non-browser caller (Postman, Paystack webhook): allow it.
  origin: (origin, callback) => callback(null, !origin || env.allowedOrigins.includes(origin)),
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Idempotency-Key'],
  exposedHeaders: ['Retry-After'],
  credentials: true,
};
// These responses depend on who is logged in. Vercel's proxy can cache upstream responses
// that allow it, so this tells every cache not to keep them.
const noStore = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};


const app = express();

// Behind the host's proxy, otherwise every user looks like one IP to the rate limiter.
app.set('trust proxy', 1);

app.use(helmet());
app.use(cors(corsOptions));

// Before the rate limiter so uptime monitors never get blocked.
app.get(HEALTH_PATH, (req, res) => sendSuccess(res, { status: 'ok' }));

app.use(globalLimiter);

// The webhook is mounted BEFORE express.json on purpose. Paystack signs the exact raw bytes
// it sends, and express.json would replace them with a parsed object. express.raw keeps
// them as a Buffer so the signature can be checked.
app.post(
  `${API_PREFIX}/payments/webhook`,
  express.raw({ type: 'application/json', limit: JSON_BODY_LIMIT }),
  webhook,
);

app.use(express.json({ limit: JSON_BODY_LIMIT }));

// Module routers are mounted here as each step adds them.

app.use(`${API_PREFIX}/auth`, noStore, authRoutes);
app.use(`${API_PREFIX}/users`, noStore, usersRoutes);
app.use(`${API_PREFIX}/categories`, noStore, categoriesRoutes);
app.use(`${API_PREFIX}/products`, noStore, productsRoutes);
app.use(`${API_PREFIX}/delivery`, noStore, deliveryRoutes)
app.use(`${API_PREFIX}/cart`, noStore, cartRoutes);
app.use(`${API_PREFIX}/wishlist`, noStore, wishlistRoutes);
app.use(`${API_PREFIX}/orders`, noStore, ordersRoutes);
app.use(`${API_PREFIX}/payments`, noStore, paymentsRoutes);
app.use(`${API_PREFIX}/admin`, noStore, adminRoutes);
app.use(`${API_PREFIX}/uploads`, noStore, uploadsRoutes);
app.use(notFound);
app.use(errorHandler);

module.exports = app;