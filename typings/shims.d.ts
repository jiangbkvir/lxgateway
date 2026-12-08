declare module 'yauzl' {
  import type { Readable } from 'node:stream'

  export interface ZipEntry {
    fileNameRaw: Buffer
    generalPurposeBitFlag: number
  }

  export interface ZipFile {
    on(event: 'entry', listener: (entry: ZipEntry) => void): this
    once(event: 'end' | 'error', listener: (error?: Error) => void): this
    readEntry(): void
    openReadStream(entry: ZipEntry, callback: (error: Error | null, stream: Readable) => void): void
    close(): void
  }

  export interface OpenOptions {
    lazyEntries?: boolean
    autoClose?: boolean
    decodeStrings?: boolean
    strictFileNames?: boolean
  }

  export function open(file: string, options: OpenOptions, callback: (error: Error | null, zip: ZipFile) => void): void
}
