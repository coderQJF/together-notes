/** Empty on success, 'legacy' on Android 9 or earlier, otherwise a displayable error. */
export function saveAlbumJpeg(path: string, complete: (error: string) => void): void

export function importReaderText(
  path: string,
  progress: (bytes: number, decoding: boolean) => void,
  complete: (error: string, text: string, bytes: number) => void
): void

export function saveGameFile(
  path: string,
  expectedSize: number,
  expectedSha: string,
  cloud: boolean,
  progress: (bytes: number) => void,
  complete: (error: string, absolutePath: string, size: number, sha256: string) => void
): void

export function onGameFileProgress(callback: (id: string, percent: number) => void): void
export function downloadGameFile(
  id: string,
  url: string,
  token: string,
  expectedSize: number,
  expectedSha: string,
  complete: (error: string, absolutePath: string, size: number, sha256: string) => void
): void

export function gameFileMatches(path: string, size: number): boolean
export function deleteGameFile(path: string): void
