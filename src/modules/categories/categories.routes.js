const express = require('express');
const controller = require('./categories.controller');
const { adminOnly } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const {
  createCategoryBody,
  updateCategoryBody,
  categoryParams,
} = require('./categories.validation');

const router = express.Router();

router.get('/', controller.getTree);
router.post('/', adminOnly, validate({ body: createCategoryBody }), controller.create);
router.patch(
  '/:id',
  adminOnly,
  validate({ params: categoryParams, body: updateCategoryBody }),
  controller.update,
);
router.delete('/:id', adminOnly, validate({ params: categoryParams }), controller.deactivate);

module.exports = router;