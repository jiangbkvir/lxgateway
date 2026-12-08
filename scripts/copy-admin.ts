import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const generated = path.join(root, '.output', 'public')
const target = path.join(root, 'public', 'admin-ui')

await fs.rm(target, { recursive: true, force: true })
await fs.mkdir(path.dirname(target), { recursive: true })
await fs.cp(generated, target, { recursive: true })

console.log('[admin] 静态后台已输出到 public/admin-ui')
