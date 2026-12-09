import { FlatCompat } from "@eslint/eslintrc";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const config = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "out/**",
      "build/**",
      "dist/**",
      ".cache/**",
      // Capacitor Android: Gradle outputs and the web assets copied by
      // `cap sync` are generated, not source.
      "android/**/build/**",
      "android/.gradle/**",
      "android/app/src/main/assets/**",
      // Phase 1 app-lock investigation scripts, not app source.
      "docs/app-lock/evidence/**",
      "android/capacitor-cordova-android-plugins/**",
    ],
  },
  ...compat.extends("next/core-web-vitals"),
];

export default config;