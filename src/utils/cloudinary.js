const { v2: cloudinary } = require('cloudinary');
const env = require('../config/env');

// The only file that uses the Cloudinary SDK. We never upload from the server (the frontend
// uploads directly), so we only need its signing helper.
// It sorts the parameters, joins them as "key=value&key=value", appends the API secret and
// hashes the result with SHA-1. Cloudinary repeats the calculation and rejects a mismatch,
// so the parameters the frontend sends must be exactly the ones signed here.
const signUploadParams = (params) => cloudinary.utils.api_sign_request(params, env.cloudinary.apiSecret);

module.exports = { signUploadParams };