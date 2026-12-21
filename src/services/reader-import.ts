export interface ReaderTextFile {
  name: string
  size: number
  text: string
}

export type ReaderImportPhase = 'choosing' | 'reading' | 'decoding'

export interface ReaderImportProgress {
  phase: ReaderImportPhase
  name?: string
  bytesRead?: number
  totalBytes?: number
}

export type ReaderImportProgressHandler = (progress: ReaderImportProgress) => void

// #ifdef WEB
function decodeWith(label: string, bytes: Uint8Array, fatal = false) {
  return new TextDecoder(label, { fatal }).decode(bytes)
}

export function decodeReaderText(source: ArrayBuffer): string {
  const bytes = new Uint8Array(source)
  if (!bytes.length) throw new Error('这个 TXT 文件是空的')

  let text = ''
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = decodeWith('utf-16le', bytes.subarray(2))
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = new Uint8Array(bytes.length - 2)
    for (let index = 2; index + 1 < bytes.length; index += 2) {
      swapped[index - 2] = bytes[index + 1]
      swapped[index - 1] = bytes[index]
    }
    text = decodeWith('utf-16le', swapped)
  } else {
    const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes
    try {
      text = decodeWith('utf-8', body, true)
    } catch {
      try { text = decodeWith('gb18030', body) }
      catch { text = decodeWith('utf-8', body) }
    }
  }

  return normalizeReaderText(text)
}
// #endif

export function normalizeReaderText(text: string) {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (!normalized) throw new Error('这个 TXT 文件没有可阅读的文字')
  return normalized
}

export function readerTitleFromFileName(value: string) {
  const tail = String(value || '').split(/[\\/]/).pop() || ''
  let decoded = tail
  try { decoded = decodeURIComponent(tail) } catch {}
  return decoded.replace(/[?#].*$/, '').replace(/\.txt$/i, '').trim().slice(0, 80) || '未命名书籍'
}
