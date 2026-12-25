import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";

export default defineConfig([
  globalIgnores([
    "node_modules/**",
    "coverage/**",
    ".agent/**",
    "test-results/**",
    "playwright-report/**",
  ]),
  js.configs.recommended,
  {
    // The Express app is CommonJS running on Node
    files: ["**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: globals.node },
  },
  {
    // Served to the browser as a plain script
    files: ["public/javascripts/**/*.js"],
    languageOptions: { sourceType: "script", globals: globals.browser },
  },
  {
    // Vitest runs test files as ES modules
    files: ["**/*.mjs", "**/*.test.js"],
    languageOptions: { sourceType: "module", globals: globals.node },
  },
  {
    // Playwright specs run in Node; the callbacks they pass to page.evaluate run in the page
    files: ["e2e/**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: { ...globals.node, ...globals.browser } },
  },
]);
