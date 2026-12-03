// Runs once after all test files: shuts the throwaway database down.
module.exports = async () => {
  await globalThis.__REPL_SET__.stop();
};