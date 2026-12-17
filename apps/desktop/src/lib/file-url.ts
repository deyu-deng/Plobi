/** Convert a local file path to a `file://` URL for Electron shell opening. */
export function fileUrl(target: string): string {
  const normalized = target.replace(/\\/g, '/')

  return normalized.startsWith('/')
    ? `file://${encodeURI(normalized)}`
    : `file:///${encodeURI(normalized)}`
}
