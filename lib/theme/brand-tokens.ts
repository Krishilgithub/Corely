/**
 * Brand colours as plain values, for places that can't read CSS variables: email HTML, the web app manifest and
 * server-rendered standalone pages. Same source and maths as app/theme.css (brand.config.ts → npm run theme).
 */
import { brand } from "@/brand.config";
import { darkTokens, lightTokens } from "./build-theme";

export const brandLight = lightTokens(brand.primary);
export const brandDark = darkTokens(brand.primary);
