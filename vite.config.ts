import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { pmMinutes } from "./vite-pm-plugin";
import { idxApi } from "./vite-index-plugin";

// Bound to 127.0.0.1 (see package.json scripts): the dev server is never
// reachable from other machines, so local client data stays local.
//
// The CSP below is the hard stop: the page may only talk to itself (and the
// local HMR websocket). Even if code is later changed or a dependency is
// compromised, the browser refuses to send an uploaded file to any other host.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'", // Vite's React refresh preamble is inline in dev
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
  "form-action 'none'",
  "frame-src blob:", // the Report tab's PDF preview: a local blob: URL made in this page, nothing leaves the machine
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");
const headers = { "Content-Security-Policy": csp, "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };

export default defineConfig({
  plugins: [react(), pmMinutes(), idxApi()],
  server: { port: 5173, strictPort: false, host: "127.0.0.1", headers },
  preview: { host: "127.0.0.1", headers },
});
