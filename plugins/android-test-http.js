const { AndroidConfig, withAndroidManifest, withAppBuildGradle } = require("expo/config-plugins");

// Opt in per Gradle invocation. HTTP carries the token unencrypted.
module.exports = function withAndroidTestHttp(config) {
  withAndroidManifest(config, mod => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.$["android:usesCleartextTraffic"] = "${meriTestHttp}";
    return mod;
  });
  return withAppBuildGradle(config, mod => {
    const { contents } = mod.modResults;
    if (!contents.includes("manifestPlaceholders.meriTestHttp")) {
      mod.modResults.contents = contents +
        "\nandroid.defaultConfig.manifestPlaceholders.meriTestHttp = " +
        "(findProperty('meriTestHttp') ?: 'false').toBoolean()\n";
    }
    return mod;
  });
};
