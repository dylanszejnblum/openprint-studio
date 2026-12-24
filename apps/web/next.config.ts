import path from "node:path";
import type { NextConfig } from "next";

// The Tauri desktop app embeds a static export (`out/`) served from the app bundle.
const staticExport = process.env.OPENPRINT_STATIC_EXPORT === "1";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: path.join(process.cwd(), "../.."),
  ...(staticExport ? { output: "export" as const, images: { unoptimized: true } } : {}),
  transpilePackages: [
    "@openprint/protocol",
    "@openprint/raster",
    "@openprint/bluetooth",
    "@openprint/documents",
    "@openprint/generators",
    "@openprint/templates",
    "@openprint/ui",
  ],
};

// `headers()` is unsupported with `output: "export"`; the desktop bundle is a local webview anyway.
if (!staticExport) {
  nextConfig.headers = async () => [
    {
      source: "/(.*)",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "bluetooth=(self), camera=(self), clipboard-read=(self)" },
      ],
    },
    {
      source: "/sw.js",
      headers: [
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Service-Worker-Allowed", value: "/" },
      ],
    },
  ];
}

export default nextConfig;
