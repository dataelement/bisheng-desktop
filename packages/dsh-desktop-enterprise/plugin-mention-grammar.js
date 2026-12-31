// The editor, history renderer and host parse exactly the same spelling.
// Escape opening brackets too: a title must never embed a second plugin link.
const pattern = /@\[((?:\\[\\[\]]|[^\\[\]\r\n])+)\]\(bisheng-plugin:v1:([a-f0-9]{64})\)/gu

export function formatMention({ title, ref }) {
  const label = title.replace(/[\r\n]+/gu, ' ').replace(/[\\[\]]/gu, '\\$&')
  return '@[' + label + '](bisheng-plugin:v1:' + ref + ')'
}

export function nextMention(text, from = 0) {
  pattern.lastIndex = from
  const match = pattern.exec(text)
  if (!match) return undefined
  return {
    start: match.index, end: pattern.lastIndex,
    label: match[1].replace(/\\(.)/gu, '$1'), ref: match[2]
  }
}
