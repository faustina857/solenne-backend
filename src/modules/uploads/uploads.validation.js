const Joi = require('joi');
const env = require('../../config/env');
const { MESSAGES } = require('../../utils/messages');
const { IMAGE_URL_MAX_LENGTH, IMAGE_PUBLIC_ID_MAX_LENGTH } = require('../../constants');

// Every image we store must live in OUR Cloudinary account. Checking the start of the string
// (not a regular expression built from the env value) keeps it simple and safe.
const CLOUDINARY_URL_PREFIX = `https://res.cloudinary.com/${env.cloudinary.cloudName}/image/upload/`;

// The one image shape ({ url, publicId }) shared by products and categories.
const image = Joi.object({
  url: Joi.string()
    .trim()
    .uri({ scheme: 'https' })
    .max(IMAGE_URL_MAX_LENGTH)
    .custom((value, helpers) =>
      value.startsWith(CLOUDINARY_URL_PREFIX) ? value : helpers.error('any.invalid'),
    )
    .messages({ 'any.invalid': MESSAGES.IMAGE_URL_INVALID })
    .required(),
  publicId: Joi.string().trim().max(IMAGE_PUBLIC_ID_MAX_LENGTH).required(),
});

module.exports = { image };