// Browser tests (npm run test:e2e): Chromium against e2e/server.js, the app with its outside
// services faked. See docs/development.md.
const { execFileSync } = require("node:child_process");
const { defineConfig, devices } = require("@playwright/test");

// A free port, picked once: the workers inherit E2E_PORT and load this file again
process.env.E2E_PORT ||= execFileSync(process.execPath, [
  "-e",
  "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})",
])
  .toString()
  .trim();
const baseURL = `http://127.0.0.1:${process.env.E2E_PORT}`;

module.exports = defineConfig({
  testDir: "e2e",
  testMatch: "*.spec.js",
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    {
      name: "phone",
      use: { ...devices["Desktop Chrome"], viewport: { width: 360, height: 740 } },
    },
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: "node e2e/server.js",
    url: `${baseURL}/privacy`,
    env: { PORT: process.env.E2E_PORT },
    reuseExistingServer: false,
  },
});
