// Auto-imported lifecycle hooks and native APIs used by uni-app x 5.39.
// The shared TypeScript checker also loads the mini-program declarations.
declare function onLaunch(callback: () => void): void
declare function onAppShow(callback: () => void): void
declare function onAppHide(callback: () => void): void
declare function onLastPageBackPress(callback: () => void): void

interface Uni {
  exit(): void
  onPrivacyAuthorizationChange(callback: (result: { needAuthorization: boolean }) => void): number
  offPrivacyAuthorizationChange(id: number): void
  createCanvasContextAsync(options: {
    id: string
    component: unknown
    success: (canvas: { toDataURL(): string; getContext(type: '2d'): CanvasRenderingContext2D | null }) => void
    fail: () => void
  }): void
}
