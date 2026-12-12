// Runs the POC's tests with the mobile project's Jest (jest-expo preset, Babel
// config and node_modules): rootDir is mobile/, and only this folder is searched
// for tests. Run from mobile/: see the `test` script in package.json.
const path = require('path');

const mobile = path.resolve(__dirname, '../../../mobile');

module.exports = {
  ...require(path.join(mobile, 'jest.config.js')),
  rootDir: mobile,
  roots: [__dirname],
  setupFiles: [],
};
