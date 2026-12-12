/**
 * Config plugin: the only iOS background mode the app declares is `location`.
 *
 * Background location exists for an armed breadcrumb recording and nothing
 * else (`src/services/background-location.ts`). expo-task-manager's own config
 * plugin, which Expo applies automatically, adds the `fetch` background mode
 * for background-fetch tasks; the app has none, so this takes `fetch` out
 * again, leaving `UIBackgroundModes` saying exactly what the app does.
 */

const { withInfoPlist } = require('expo/config-plugins');

const withLocationBackgroundOnly = (config) =>
  withInfoPlist(config, (cfg) => {
    const modes = cfg.modResults.UIBackgroundModes;
    if (Array.isArray(modes)) {
      cfg.modResults.UIBackgroundModes = modes.filter((m) => m !== 'fetch');
    }
    return cfg;
  });

module.exports = withLocationBackgroundOnly;
