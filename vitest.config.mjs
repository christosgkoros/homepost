import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["**/*.test.{js,mjs}"],
    // e2e/ is Playwright's (npm run test:e2e)
    exclude: ["node_modules/**", ".agent/**", "e2e/**"],
    coverage: {
      enabled: true,
      provider: "v8",
      reporter: ["text-summary"],
      include: [
        "app.js",
        "config.js",
        "auth/**",
        "db/**",
        "routes/**",
        "util/**",
        "public/javascripts/**",
      ],
      exclude: ["**/*.test.{js,mjs}", "scripts/**", "bin/**", "migrations/**"],
      // The floor: measured coverage rounded down, minus 2. Raise these when
      // coverage goes up; never lower them (docs/development.md).
      thresholds: {
        lines: 82,
        branches: 78,
        functions: 79,
        statements: 81,
      },
    },
  },
});
