import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icons/apple-touch-icon.png", "icons/favicon-64.png", "icons/logo-256.png"],
      manifest: {
        name: "DDS Team",
        short_name: "DDS Team",
        description: "DDS Marine — clock-in and project tracker",
        theme_color: "#0E2240",
        background_color: "#F7F3EA",
        id: "/",
        display: "standalone",
        start_url: "/",
        scope: "/",
        // A link to DDS Team opens in the installed app's existing window, not a new one.
        launch_handler: { client_mode: ["navigate-existing", "auto"] },
        handle_links: "preferred",
        // Right-click the taskbar / dock icon (or long-press on Android).
        shortcuts: [
          { name: "My Day", short_name: "My Day", description: "Clock in and check in", url: "/my-day", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
          { name: "Board", short_name: "Board", description: "Task board", url: "/board", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
          { name: "Live status", short_name: "Live", description: "Who is working (admins)", url: "/dashboard", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
          { name: "Projects", short_name: "Projects", url: "/projects", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
        ],
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        navigateFallback: "/index.html",
        // Notification handlers for hourly check-in reminders.
        importScripts: ["/push-sw.js"],
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // Never cache Supabase API traffic: data must always be live.
        runtimeCaching: [],
      },
    }),
  ],
});
