const express = require('express');
const { authenticate } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { verify } = require('./payments.controller');
const { verifyBody } = require('./payments.validation');

const router = express.Router();

router.post('/verify', authenticate, validate({ body: verifyBody }), verify);

module.exports = router;