import { defineConfig } from "vitest/config";

// Each test file migrates a fresh database first, and a busy machine slows that and the storage
// calls well past vitest's defaults.
export default defineConfig({ test: { hookTimeout: 120_000, testTimeout: 120_000 } });
