const uploadsService = require('./uploads.service');
const { sendSuccess } = require('../../utils/sendResponse');

const getSignature = (req, res) => sendSuccess(res, uploadsService.createUploadSignature());

module.exports = { getSignature };