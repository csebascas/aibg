import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Bound to 127.0.0.1 (see package.json scripts): the dev server is never
// reachable from other machines, so local client data stays local.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: false },
});
