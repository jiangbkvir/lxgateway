import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface Semver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

const PRE = 'prerelease'
const RELEASE = 'release'

const emptySemver: Semver = { major: 0, minor: 0, patch: 0, prerelease: [] }

export function parseSemver(value: unknown): Semver | null {
  const text = String(value ?? '').trim().replace(/^v/i, '')
  if (!text) return null
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[\dA-Za-z.-]+)?$/.exec(text)
  if (!match) return null
  const prerelease = match[4] ? match[4].split('.').filter(Boolean) : []
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease }
}

export function compareSemver(left: Semver, right: Semver): number {
  if (left.major !== right.major) return left.major - right.major
  if (left.minor !== right.minor) return left.minor - right.minor
  if (left.patch !== right.patch) return left.patch - right.patch
  if (!left.prerelease.length && !right.prerelease.length) return 0
  if (!left.prerelease.length) return 1
  if (!right.prerelease.length) return -1
  const length = Math.max(left.prerelease.length, right.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const a = left.prerelease[index]
    const b = right.prerelease[index]
    if (a === b) continue
    if (a === undefined) return -1
    if (b === undefined) return 1
    const aNumeric = /^\d+$/.test(a)
    const bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) return Number(a) - Number(b)
    if (aNumeric) return -1
    if (bNumeric) return 1
    return a < b ? -1 : 1
  }
  return 0
}

export function semverTag(value: unknown): string | null {
  const parsed = parseSemver(value)
  if (!parsed) return null
  return `${parsed.major}.${parsed.minor}.${parsed.patch}${parsed.prerelease.length ? `-${parsed.prerelease.join('.')}` : ''}`
}

export function compareVersion(left: unknown, right: unknown): number {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a && !b) return 0
  if (!a) return -1
  if (!b) return 1
  return compareSemver(a, b)
}

export function isNewerVersion(candidate: unknown, current: unknown): boolean {
  return compareVersion(candidate, current) > 0
}

export function isDevBuild(value: unknown): boolean {
  const text = String(value ?? '').trim()
  return /^0\.0\.0-dev(?:$|[-.])/i.test(text) || /-dev(?:$|[-.])/i.test(text)
}

const packagePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json')

export function currentAppVersion(): string {
  const fromEnv = String(process.env.APP_VERSION ?? '').trim()
  if (fromEnv) return fromEnv
  try {
    const parsed = JSON.parse(fs.readFileSync(packagePath, 'utf8')) as { version?: unknown }
    if (parsed?.version) return `${parsed.version}-dev`
  } catch {}
  return '0.0.0-dev'
}

const isSemver = (value: unknown): value is Semver => Boolean(parseSemver(value))

export { emptySemver, isSemver, PRE, RELEASE }
