const express = require('express');
const controller = require('./uploads.controller');
const { adminOnly } = require('../../middleware/auth');

const router = express.Router();

router.post('/signature', adminOnly, controller.getSignature);

module.exports = router;