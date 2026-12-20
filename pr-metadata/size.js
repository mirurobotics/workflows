const { parseNumstat } = require('../ai-review/lib/diff.js')

const GO_GENERATED_HEADER = /^\/\/ Code generated .* DO NOT EDIT\.$/
const GENERATED_ATTRIBUTE_VALUES = ['set', 'true']

async function changedLines (git) {
  const numstat = await git(['diff', '--no-ext-diff', '--no-textconv', '-M', '--numstat', '-z', 'HEAD^1', 'HEAD'])
  const files = parseNumstat(numstat).filter((file) => file.additions + file.deletions > 0)
  if (files.length === 0) return 0
  const marked = await markedGenerated(git, files.map((file) => file.filename))
  let lines = 0
  for (const file of files) {
    if (marked.has(file.filename) || await hasGeneratedHeader(git, file.filename)) continue
    lines += file.additions + file.deletions
  }
  return lines
}

async function markedGenerated (git, paths) {
  const fields = (await git(['check-attr', '-z', 'linguist-generated', '--', ...paths])).split('\0')
  const marked = new Set()
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (GENERATED_ATTRIBUTE_VALUES.includes(fields[i + 2])) marked.add(fields[i])
  }
  return marked
}

async function hasGeneratedHeader (git, path) {
  for (const line of (await blob(git, path)).split('\n')) {
    const text = line.trim()
    if (GO_GENERATED_HEADER.test(text)) return true
    if (text !== '' && !text.startsWith('//')) return false
  }
  return false
}

async function blob (git, path) {
  try {
    return await git(['cat-file', 'blob', `HEAD:${path}`])
  } catch {
    return git(['cat-file', 'blob', `HEAD^1:${path}`])
  }
}

module.exports = { changedLines }
