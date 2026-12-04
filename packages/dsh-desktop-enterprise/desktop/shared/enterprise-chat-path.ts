/** Convert a physical platform pathname to the route understood by Chat and its host. */
export function enterpriseChatPathname(pathname: string, basePath: string): string {
  const prefix = basePath.replace(/\/+$/u, '')
  if (!prefix) return pathname
  if (pathname === prefix) return '/'
  return pathname.startsWith(prefix + '/') ? pathname.slice(prefix.length) : ''
}
