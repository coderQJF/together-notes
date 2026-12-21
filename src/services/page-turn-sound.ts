const SOUND_PATH = '/static/reader-page-turn.wav'
let audio: ReturnType<typeof uni.createInnerAudioContext> | undefined

export function preparePageTurnSound() {
  if (!audio) {
    try {
      audio = uni.createInnerAudioContext()
      audio.volume = 0.28
      audio.src = SOUND_PATH
    } catch {
      destroyPageTurnSound()
    }
  }
  return audio
}

export function playPageTurnSound(enabled: boolean) {
  if (!enabled) return
  try {
    const player = preparePageTurnSound()
    player?.stop()
    player?.play()
  } catch {
    // An unavailable audio device must never interrupt page turns.
  }
}

export function destroyPageTurnSound() {
  audio?.destroy()
  audio = undefined
}
