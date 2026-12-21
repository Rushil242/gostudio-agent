// Tests run in plain Node. This file stops Vitest from loading the Cloudflare plugin in vite.config.ts.
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
