import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The client used to read a shared sync key from VITE_FLASHCARDS_SYNC_KEY. Vite
// inlines VITE_* values into the public bundle, which made that key — and so
// read/write access to its cloud library — visible to every visitor. The
// client no longer reads it; warn anyone whose build still sets it.
if (process.env.VITE_FLASHCARDS_SYNC_KEY) {
  console.warn(
    "VITE_FLASHCARDS_SYNC_KEY is set but ignored: sync keys are no longer embedded in the " +
      "public bundle. Remove it from the build environment and share keys through the Sync panel.",
  );
}

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
  },
  preview: {
    host: "0.0.0.0",
    port: parseInt(process.env.PORT ?? "4173"),
    allowedHosts: true,
  },
  server: {
    host: "0.0.0.0",
    port: parseInt(process.env.PORT ?? "5173"),
    proxy: {
      "/api": "http://127.0.0.1:3000",
    },
  },
});
