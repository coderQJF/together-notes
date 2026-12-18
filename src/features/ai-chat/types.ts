export type Settings = { configured: boolean; model: string; online: boolean; blocked: boolean; mediaLimit: number }
export type Message = { role: 'user'|'assistant'; text: string; image?: boolean; generatedImage?: string }
export type Summary = { id: string; title: string; updatedAt: number }
export type Thread = Summary & { messages: Message[] }
