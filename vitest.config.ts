import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "tests/unit/**/*.test.ts",
      "src/thermal/__tests__/**/*.test.ts",
      "src/viewer/__tests__/**/*.test.ts",
    ],
    environment: "node",
  },
});
