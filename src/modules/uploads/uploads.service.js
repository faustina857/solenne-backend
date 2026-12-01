const env = require('../../config/env');
const { signUploadParams } = require('../../utils/cloudinary');
const { MS_PER_SECOND } = require('../../constants');

// Only this file uses these. Every upload goes to one folder, in these formats only.
const UPLOAD_FOLDER = 'solenne';
const ALLOWED_FORMATS = 'jpg,png,webp';

// Gives the admin's browser a signed "ticket" to upload ONE image straight to Cloudinary.
// The secret never leaves the server. The folder and formats are part of the signature,
// so the browser can't change them without Cloudinary rejecting the upload.
// The timestamp is in seconds, as Cloudinary expects.
const createUploadSignature = () => {
  const timestamp = Math.round(Date.now() / MS_PER_SECOND);
  const signature = signUploadParams({
    allowed_formats: ALLOWED_FORMATS,
    folder: UPLOAD_FOLDER,
    timestamp,
  });
  return {
    cloudName: env.cloudinary.cloudName,
    apiKey: env.cloudinary.apiKey,
    timestamp,
    signature,
    folder: UPLOAD_FOLDER,
    allowedFormats: ALLOWED_FORMATS,
  };
};

module.exports = { createUploadSignature };