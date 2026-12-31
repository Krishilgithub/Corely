import type { MetadataRoute } from "next";
import { brandLight } from "@/lib/theme/brand-tokens";

// Lets people add Noviant to their phone's home screen and open it like an app.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Noviant",
    short_name: "Noviant",
    description: "Ask questions across your company's tools and get answers with citations.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#FAFAFA",
    theme_color: brandLight.fill,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
