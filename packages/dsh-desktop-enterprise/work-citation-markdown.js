// The Host and UI must agree on which markers were authored in prose.
// Offsets always refer to the original block, including CRLF and escapes.
const marker = /^\[[ \t]*[sS][1-9]\d*(?:[ \t]*[,，、][ \t]*[sS][1-9]\d*)*[ \t]*\]$/
const label = value => value.trim().replace(/\s+/g, ' ').toLowerCase()

export function citationMarkers(text) {
  if (!/\[\s*[sS]\d/.test(text)) return []
  const definitions = new Set()
  const prose = []
  const indents = [0]
  let fence, begin = 0
  for (const line of text.matchAll(/[^\n]+|\n/g)) {
    if (line[0] === '\n') continue
    // Indented code starts four columns beyond the current list item's content.
    const raw = line[0].replace(/^(?: {0,3}>[ \t]?)+/, '').replace(/^[ \t]+/, ws => ws.replace(/\t/g, '    '))
    if (!raw.trim()) continue
    const indent = raw.length - raw.trimStart().length
    if (!fence) {
      while (indents.at(-1) > indent) indents.pop()
    }
    let value = raw.slice(Math.min(indents.at(-1), indent))
    if (!fence) {
      const item = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?: {1,4}(?! )|[ \t])/.exec(value)
      if (item) {
        indents.push(indents.at(-1) + item[0].length)
        value = value.slice(item[0].length)
      }
    }
    const token = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(value)
    const definition = /^ {0,3}\[([^\]]+)\]:\s*/.exec(value)
    if (!fence && !token && !definition && !/^( {4}|\t)/.test(value)) continue
    if (line.index > begin) prose.push([begin, line.index])
    begin = line.index + line[0].length
    if (fence) {
      if (token && token[1].startsWith(fence) && !token[2].trim()) fence = undefined
    } else if (token) fence = token[1]
    else if (definition) definitions.add(label(definition[1]))
  }
  if (!fence) prose.push([begin, text.length])

  const result = []
  for (const [start, limit] of prose) {
    const brackets = []
    const tokens = /<!--|\\[\s\S]|`+|\[|\]/g
    tokens.lastIndex = start
    let token
    while ((token = tokens.exec(text)) && token.index < limit) {
      if (token[0] === '<!--') {
        const end = text.indexOf('-->', tokens.lastIndex)
        if (end < 0 || end >= limit) break
        tokens.lastIndex = end + 3
      } else if (token[0][0] === '`') {
        // Only a run of the same length closes an inline code span.
        const runs = /`+/g
        runs.lastIndex = tokens.lastIndex
        let run
        while ((run = runs.exec(text)) && run.index < limit) {
          if (run[0] === token[0]) { tokens.lastIndex = runs.lastIndex; break }
        }
      } else if (token[0] === '[') {
        brackets.push({ start: token.index, count: result.length })
      } else if (token[0] === ']' && brackets.length) {
        const open = brackets.pop()
        const end = tokens.lastIndex
        const body = text.slice(open.start, end)
        const target = definitions.size && text[end] === '[' ? text.indexOf(']', end + 1) : -1
        const reference = target !== -1 && definitions.has(label(text.slice(end + 1, target)))
        if (reference || text[end] === '(' || (definitions.size && body.length <= 1001 && definitions.has(label(body.slice(1, -1))))) {
          result.length = open.count
          if (reference) tokens.lastIndex = target + 1
          else if (text[end] === '(') {
            let depth = 1
            for (let i = end + 1; i < limit; i++) {
              if (text[i] === '\\') i++
              else if (text[i] === '(') depth++
              else if (text[i] === ')' && --depth === 0) { tokens.lastIndex = i + 1; break }
            }
          }
        } else if (marker.test(body)) {
          const refs = body.match(/[sS]\d+/g)
          result.push({ start: open.start, end, refs })
        }
      }
    }
  }
  return result
}

export function citationRefs(text) {
  return [...new Set(citationMarkers(text).flatMap(group => group.refs.map(ref => ref.toUpperCase())))]
}
