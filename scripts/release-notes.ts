export function releaseNotes(changelog: string, tag: string): string {
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) throw new Error(`Invalid release tag: ${tag}`)
  const lines = changelog.split(/\r?\n/)
  const headings = lines.flatMap((line, index) => line.trimEnd() === `## ${tag}` ? [index] : [])
  const [start] = headings
  if (start === undefined || headings.length !== 1) throw new Error(`Expected exactly one ## ${tag} in CHANGELOG.md`)
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line))
  const notes = lines.slice(start + 1, end === -1 ? undefined : end).join("\n").trim()
  if (!notes) throw new Error(`CHANGELOG.md has no notes for ${tag}`)
  return notes
}

if (import.meta.main) {
  const tag = process.argv[2]
  if (!tag) throw new Error("Usage: bun scripts/release-notes.ts <tag>")
  console.write(releaseNotes(await Bun.file(new URL("../CHANGELOG.md", import.meta.url)).text(), tag))
}
