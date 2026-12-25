/**
 * Resolve root-relative public asset paths against Vite's BASE_URL so the app
 * works identically on `/`, LAN/Tailscale, and GitHub Pages subpaths (`/<repo>/`).
 */
export function assetUrl(path: string): string {
  if (!path || /^(https?:|blob:|data:)/i.test(path)) return path
  const clean = path.replace(/^\/+/, '')
  const base = import.meta.env.BASE_URL || '/'
  return `${base.endsWith('/') ? base : `${base}/`}${clean}`
}
