import fs from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'

const file = path.resolve(process.cwd(), '.env')

try {
  const values = parseEnv(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] === undefined) process.env[key] = value
  }
} catch (error) {
  if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
}
