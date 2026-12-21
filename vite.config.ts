import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// One build: the React app becomes static assets, server/index.ts becomes the Worker.
export default defineConfig({ plugins: [react(), tailwindcss(), cloudflare()] });
