import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const lcovPath = process.argv[2] ?? join(root, "coverage", "lcov.info")
const MIN = Number(process.env.COVERAGE_MIN ?? 80)
const ROOTS = ["src", "pi", "browser/src"]
// Arquivo apenas de tipos (sem linhas executáveis).
const TYPE_ONLY = new Set(["browser/src/shared/types.ts"])

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, out)
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".d.ts")
    ) {
      out.push(full)
    }
  }
  return out
}

const expected = new Set()
for (const dir of ROOTS) {
  for (const file of walk(join(root, dir))) {
    const rel = relative(root, file).split(sep).join("/")
    if (!TYPE_ONLY.has(rel)) expected.add(rel)
  }
}

const records = new Map()
let current = null
for (const line of readFileSync(lcovPath, "utf8").split(/\r?\n/)) {
  if (line.startsWith("SF:")) {
    const raw = line.slice(3).replace(/\\/g, "/")
    const abs = raw.startsWith("/") ? raw : join(root, raw)
    const rel = relative(root, abs).split(sep).join("/")
    current = { rel, lf: 0, lh: 0 }
    records.set(rel, current)
  } else if (line.startsWith("LF:") && current) {
    current.lf = Number(line.slice(3))
  } else if (line.startsWith("LH:") && current) {
    current.lh = Number(line.slice(3))
  }
}

const missing = [...expected].filter((file) => !records.has(file))
const areas = {
  src: { lf: 0, lh: 0 },
  pi: { lf: 0, lh: 0 },
  browser: { lf: 0, lh: 0 },
}
let totalLF = 0
let totalLH = 0
for (const [file, record] of records) {
  if (!expected.has(file)) continue
  totalLF += record.lf
  totalLH += record.lh
  const area = file.startsWith("browser/") ? "browser" : file.startsWith("pi/") ? "pi" : "src"
  areas[area].lf += record.lf
  areas[area].lh += record.lh
}

const pct = (lh, lf) => (lf === 0 ? 100 : (100 * lh) / lf)
console.log(
  `Cobertura total: ${totalLH}/${totalLF} linhas = ${pct(totalLH, totalLF).toFixed(2)}% (mínimo ${MIN}%)`,
)
for (const [area, value] of Object.entries(areas)) {
  console.log(`  ${area}: ${value.lh}/${value.lf} = ${pct(value.lh, value.lf).toFixed(2)}%`)
}

let failed = false
if (totalLF === 0) {
  console.error("Nenhuma linha de cobertura encontrada.")
  failed = true
}
if (missing.length > 0) {
  console.error(
    `Arquivos sem cobertura (não carregados pelos testes):\n${missing.map((file) => `  - ${file}`).join("\n")}`,
  )
  failed = true
}
if (pct(totalLH, totalLF) < MIN) {
  console.error(
    `Cobertura abaixo do mínimo: ${pct(totalLH, totalLF).toFixed(2)}% < ${MIN}%.`,
  )
  failed = true
}
for (const [area, value] of Object.entries(areas)) {
  if (pct(value.lh, value.lf) < MIN) {
    console.error(
      `Cobertura de ${area} abaixo do mínimo: ${pct(value.lh, value.lf).toFixed(2)}% < ${MIN}%.`,
    )
    failed = true
  }
}
if (failed) process.exit(1)
