/**
 * Shared type definitions for the StarNet messaging engine.
 *
 * Pure data contracts — no runtime code lives here.
 */

export interface Contact {
  id: string
  username: string
  displayName: string
  avatar?: string
  publicKey: string
  encryptionPublicKey: string
  lastSeen: number
  isOnline: boolean
  isVerified: boolean
  reputation: number
}

export interface Message {
  id: string
  chatId: string
  senderId: string
  receiverId: string
  content: string
  contentType: "text" | "image" | "file" | "voice" | "video" | "system"
  timestamp: number
  status: "sending" | "sent" | "delivered" | "read" | "failed"
  replyTo?: string
  reactions?: MessageReaction[]
  isEncrypted: boolean
  signature?: string
  metadata?: MessageMetadata
}

export interface MessageMetadata {
  fileName?: string
  fileSize?: number
  fileMimeType?: string
  duration?: number
  thumbnail?: string
  dimensions?: { width: number; height: number }
}

export interface MessageReaction {
  userId: string
  emoji: string
  timestamp: number
}

export interface Chat {
  id: string
  type: "private" | "group" | "channel"
  participants: string[]
  name?: string
  avatar?: string
  lastMessage?: Message
  unreadCount: number
  isPinned: boolean
  isMuted: boolean
  isArchived: boolean
  createdAt: number
  updatedAt: number
  encryptionKey?: string
}

export interface TypingIndicator {
  chatId: string
  userId: string
  timestamp: number
}

export interface MessageSearchResult {
  message: Message
  chat: Chat
  matchedText: string
}

/** Listener callback signature used by the messaging engine event bus. */
export type MessagingEventListener = (data: unknown) => void

/** Persisted shape of the `starnet_messages` blob in distributed storage. */
export type PersistedMessageMap = Record<string, Message[]>
