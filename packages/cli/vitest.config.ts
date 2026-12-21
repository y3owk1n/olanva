import { defineConfig } from "vitest/config";

// Each test file migrates a fresh database first, which takes longer than 10s on a busy machine.
export default defineConfig({ test: { hookTimeout: 60_000 } });
