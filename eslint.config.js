const js = require('@eslint/js');

// Node.js globals that aren't built into plain JavaScript.
// (require, module, exports and __dirname come from sourceType: 'commonjs'.
// globalThis is part of modern JavaScript, so it is known already.)
const nodeGlobals = {
  process: 'readonly',
  console: 'readonly',
  Buffer: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  fetch: 'readonly',
  Response: 'readonly',
  AbortSignal: 'readonly',
  URL: 'readonly',
};

module.exports = [
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: nodeGlobals,
    },
    rules: {
      // Express error handlers must declare all 4 arguments, even when `next` isn't used.
      'no-unused-vars': ['error', { argsIgnorePattern: '^next$', ignoreRestSiblings: true }],
      // Pino is the logger.
      'no-console': 'error',
    },
  },
  {
    // Jest puts `jest` in scope for every test and setup file, so it is a known name here only.
    // This block is merged with the one above, so the Node globals still apply.
    files: ['tests/**/*.js'],
    languageOptions: {
      globals: { jest: 'readonly' },
    },
  },
];