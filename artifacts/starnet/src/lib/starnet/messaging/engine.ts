/**
 * StarNet messaging engine.
 *
 * Process-wide store + behaviour for contacts, chats, messages, reactions,
 * typing indicators, and search. Persists to `distributedStorage` (replicated)
 * and emits events through a tiny in-memory pub/sub bus.
 */

import { cryptoEngine } from "../core"
import { distributedStorage } from "../storage/distributed-storage"
import { messageCrypto } from "./crypto"
import { createDemoData } from "./demo-data"
import type {
  Chat,
  Contact,
  Message,
  MessageMetadata,
  MessageSearchResult,
  MessagingEventListener,
  PersistedMessageMap,
  TypingIndicator,
} from "./types"

const STORAGE_KEYS = {
  contacts: "starnet_contacts",
  chats: "starnet_chats",
  messages: "starnet_messages",
} as const

const MESSAGES_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const PER_CHAT_HISTORY_LIMIT = 100
const SEND_ACK_DELAY_MS = 300
const DELIVERY_DELAY_MS = 500
const TYPING_TIMEOUT_MS = 5000

export class MessagingEngine {
  private static instance: MessagingEngine

  private contacts: Map<string, Contact> = new Map()
  private chats: Map<string, Chat> = new Map()
  private messages: Map<string, Message[]> = new Map()
  private typingIndicators: Map<string, TypingIndicator[]> = new Map()
  private currentUserId = ""
  private listeners: Map<string, MessagingEventListener[]> = new Map()

  static getInstance(): MessagingEngine {
    if (!MessagingEngine.instance) {
      MessagingEngine.instance = new MessagingEngine()
    }
    return MessagingEngine.instance
  }

  async initialize(userId: string): Promise<void> {
    this.currentUserId = userId
    await this.loadFromStorage()
    this.seedDemoIfEmpty()
  }

  // ============================================
  // PERSISTENCE
  // ============================================

  private async loadFromStorage(): Promise<void> {
    if (typeof window === "undefined") return

    const [storedContacts, storedChats, storedMessages] = await Promise.all([
      distributedStorage.getItem(STORAGE_KEYS.contacts),
      distributedStorage.getItem(STORAGE_KEYS.chats),
      distributedStorage.getItem(STORAGE_KEYS.messages),
    ])

    if (Array.isArray(storedContacts)) {
      this.contacts = new Map(storedContacts as Array<[string, Contact]>)
    }

    if (Array.isArray(storedChats)) {
      this.chats = new Map(storedChats as Array<[string, Chat]>)
    }

    if (storedMessages && typeof storedMessages === "object") {
      this.messages = new Map(
        Object.entries(storedMessages as PersistedMessageMap),
      )
    }
  }

  private async saveToStorage(): Promise<void> {
    if (typeof window === "undefined") return

    await distributedStorage.setItem(STORAGE_KEYS.contacts, [...this.contacts], {
      replicate: true,
    })
    await distributedStorage.setItem(STORAGE_KEYS.chats, [...this.chats], {
      replicate: true,
    })

    const messagesObj: PersistedMessageMap = {}
    this.messages.forEach((msgs, chatId) => {
      messagesObj[chatId] = msgs.slice(-PER_CHAT_HISTORY_LIMIT)
    })
    await distributedStorage.setItem(STORAGE_KEYS.messages, messagesObj, {
      ttl: MESSAGES_TTL_MS,
      replicate: true,
    })
  }

  private seedDemoIfEmpty(): void {
    if (this.contacts.size > 0) return

    const { contacts, chats } = createDemoData(this.currentUserId)

    contacts.forEach((contact) => {
      this.contacts.set(contact.id, contact)
    })

    chats.forEach(({ chat, messages }) => {
      const lastMsg = messages[messages.length - 1]
      chat.lastMessage = lastMsg
      this.chats.set(chat.id, chat)
      this.messages.set(chat.id, messages)
    })

    void this.saveToStorage()
  }

  // ============================================
  // CONTACTS
  // ============================================

  getContacts(): Contact[] {
    return Array.from(this.contacts.values())
  }

  getContact(contactId: string): Contact | undefined {
    return this.contacts.get(contactId)
  }

  async searchContacts(query: string): Promise<Contact[]> {
    const lowerQuery = query.toLowerCase()
    return Array.from(this.contacts.values()).filter(
      (contact) =>
        contact.username.toLowerCase().includes(lowerQuery) ||
        contact.displayName.toLowerCase().includes(lowerQuery),
    )
  }

  async addContact(username: string): Promise<Contact | null> {
    // Simulate P2P contact discovery
    await new Promise((resolve) => setTimeout(resolve, 500))

    const newContact: Contact = {
      id: `contact_${Date.now()}`,
      username,
      displayName: username,
      publicKey: await cryptoEngine.generateIdentityId(),
      encryptionPublicKey: await cryptoEngine.generateIdentityId(),
      lastSeen: Date.now(),
      isOnline: Math.random() > 0.5,
      isVerified: false,
      reputation: 50,
    }

    this.contacts.set(newContact.id, newContact)
    void this.saveToStorage()
    this.emit("contactAdded", newContact)

    return newContact
  }

  // ============================================
  // CHATS
  // ============================================

  getChats(): Chat[] {
    return Array.from(this.chats.values()).sort((a, b) => {
      if (a.isPinned && !b.isPinned) return -1
      if (!a.isPinned && b.isPinned) return 1
      return b.updatedAt - a.updatedAt
    })
  }

  getChat(chatId: string): Chat | undefined {
    return this.chats.get(chatId)
  }

  async createChat(contactId: string): Promise<Chat> {
    // Reuse an existing 1:1 chat with the same contact if one exists
    const existingChat = Array.from(this.chats.values()).find(
      (chat) =>
        chat.type === "private" && chat.participants.includes(contactId),
    )

    if (existingChat) return existingChat

    const newChat: Chat = {
      id: `chat_${Date.now()}`,
      type: "private",
      participants: [this.currentUserId, contactId],
      unreadCount: 0,
      isPinned: false,
      isMuted: false,
      isArchived: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    this.chats.set(newChat.id, newChat)
    this.messages.set(newChat.id, [])
    void this.saveToStorage()
    this.emit("chatCreated", newChat)

    return newChat
  }

  async pinChat(chatId: string, pinned: boolean): Promise<void> {
    const chat = this.chats.get(chatId)
    if (!chat) return
    chat.isPinned = pinned
    this.chats.set(chatId, chat)
    void this.saveToStorage()
    this.emit("chatUpdated", chat)
  }

  async muteChat(chatId: string, muted: boolean): Promise<void> {
    const chat = this.chats.get(chatId)
    if (!chat) return
    chat.isMuted = muted
    this.chats.set(chatId, chat)
    void this.saveToStorage()
    this.emit("chatUpdated", chat)
  }

  async archiveChat(chatId: string, archived: boolean): Promise<void> {
    const chat = this.chats.get(chatId)
    if (!chat) return
    chat.isArchived = archived
    this.chats.set(chatId, chat)
    void this.saveToStorage()
    this.emit("chatUpdated", chat)
  }

  async deleteChat(chatId: string): Promise<void> {
    this.chats.delete(chatId)
    this.messages.delete(chatId)
    void this.saveToStorage()
    this.emit("chatDeleted", chatId)
  }

  // ============================================
  // MESSAGES
  // ============================================

  getMessages(chatId: string): Message[] {
    return this.messages.get(chatId) || []
  }

  async sendMessage(
    chatId: string,
    content: string,
    contentType: Message["contentType"] = "text",
    replyTo?: string,
    metadata?: MessageMetadata,
  ): Promise<Message> {
    const chat = this.chats.get(chatId)
    if (!chat) throw new Error("Chat not found")

    const receiverId =
      chat.type === "private"
        ? chat.participants.find((p) => p !== this.currentUserId) || chatId
        : chatId

    const messageId = await messageCrypto.generateMessageId()

    const message: Message = {
      id: messageId,
      chatId,
      senderId: this.currentUserId,
      receiverId,
      content,
      contentType,
      timestamp: Date.now(),
      status: "sending",
      replyTo,
      isEncrypted: true,
      metadata,
    }

    const chatMessages = this.messages.get(chatId) || []
    chatMessages.push(message)
    this.messages.set(chatId, chatMessages)

    chat.lastMessage = message
    chat.updatedAt = Date.now()
    this.chats.set(chatId, chat)

    void this.saveToStorage()
    this.emit("messageSent", message)

    // Simulate sending → sent → delivered transitions
    setTimeout(() => {
      message.status = "sent"
      void this.saveToStorage()
      this.emit("messageStatusChanged", message)

      setTimeout(() => {
        message.status = "delivered"
        void this.saveToStorage()
        this.emit("messageStatusChanged", message)
      }, DELIVERY_DELAY_MS)
    }, SEND_ACK_DELAY_MS)

    return message
  }

  async markAsRead(chatId: string): Promise<void> {
    const chat = this.chats.get(chatId)
    if (!chat) return

    chat.unreadCount = 0
    this.chats.set(chatId, chat)

    const messages = this.messages.get(chatId) || []
    messages.forEach((msg) => {
      if (msg.senderId !== this.currentUserId && msg.status !== "read") {
        msg.status = "read"
      }
    })
    this.messages.set(chatId, messages)

    void this.saveToStorage()
    this.emit("chatUpdated", chat)
  }

  async deleteMessage(chatId: string, messageId: string): Promise<void> {
    const messages = this.messages.get(chatId) || []
    const index = messages.findIndex((m) => m.id === messageId)
    if (index === -1) return

    messages.splice(index, 1)
    this.messages.set(chatId, messages)

    const chat = this.chats.get(chatId)
    if (chat) {
      chat.lastMessage = messages[messages.length - 1]
      this.chats.set(chatId, chat)
    }

    void this.saveToStorage()
    this.emit("messageDeleted", { chatId, messageId })
  }

  async addReaction(
    chatId: string,
    messageId: string,
    emoji: string,
  ): Promise<void> {
    const messages = this.messages.get(chatId) || []
    const message = messages.find((m) => m.id === messageId)
    if (!message) return

    if (!message.reactions) message.reactions = []

    const existingIndex = message.reactions.findIndex(
      (r) => r.userId === this.currentUserId,
    )

    if (existingIndex !== -1) {
      message.reactions[existingIndex].emoji = emoji
    } else {
      message.reactions.push({
        userId: this.currentUserId,
        emoji,
        timestamp: Date.now(),
      })
    }

    this.messages.set(chatId, messages)
    void this.saveToStorage()
    this.emit("messageUpdated", message)
  }

  // ============================================
  // SEARCH
  // ============================================

  async searchMessages(query: string): Promise<MessageSearchResult[]> {
    const results: MessageSearchResult[] = []
    const lowerQuery = query.toLowerCase()

    this.messages.forEach((messages, chatId) => {
      const chat = this.chats.get(chatId)
      if (!chat) return

      messages.forEach((message) => {
        if (message.content.toLowerCase().includes(lowerQuery)) {
          results.push({
            message,
            chat,
            matchedText: message.content,
          })
        }
      })
    })

    return results.sort((a, b) => b.message.timestamp - a.message.timestamp)
  }

  // ============================================
  // TYPING INDICATORS
  // ============================================

  setTyping(chatId: string, isTyping: boolean): void {
    if (isTyping) {
      const indicators = this.typingIndicators.get(chatId) || []
      const existing = indicators.find((i) => i.userId === this.currentUserId)
      if (!existing) {
        indicators.push({
          chatId,
          userId: this.currentUserId,
          timestamp: Date.now(),
        })
        this.typingIndicators.set(chatId, indicators)
      }
    } else {
      const indicators = this.typingIndicators.get(chatId) || []
      const filtered = indicators.filter(
        (i) => i.userId !== this.currentUserId,
      )
      this.typingIndicators.set(chatId, filtered)
    }
    this.emit("typingChanged", { chatId, isTyping })
  }

  getTypingUsers(chatId: string): string[] {
    const indicators = this.typingIndicators.get(chatId) || []
    const now = Date.now()
    return indicators
      .filter(
        (i) =>
          now - i.timestamp < TYPING_TIMEOUT_MS &&
          i.userId !== this.currentUserId,
      )
      .map((i) => i.userId)
  }

  // ============================================
  // EVENT SYSTEM
  // ============================================

  on(event: string, callback: MessagingEventListener): void {
    const listeners = this.listeners.get(event) || []
    listeners.push(callback)
    this.listeners.set(event, listeners)
  }

  off(event: string, callback: MessagingEventListener): void {
    const listeners = this.listeners.get(event) || []
    const index = listeners.indexOf(callback)
    if (index !== -1) {
      listeners.splice(index, 1)
      this.listeners.set(event, listeners)
    }
  }

  private emit(event: string, data: unknown): void {
    const listeners = this.listeners.get(event) || []
    listeners.forEach((callback) => callback(data))
  }

  // ============================================
  // UTILITIES
  // ============================================

  getTotalUnreadCount(): number {
    let count = 0
    this.chats.forEach((chat) => {
      if (!chat.isMuted && !chat.isArchived) {
        count += chat.unreadCount
      }
    })
    return count
  }

  getChatPartner(chat: Chat): Contact | undefined {
    if (chat.type !== "private") return undefined
    const partnerId = chat.participants.find((p) => p !== this.currentUserId)
    return partnerId ? this.contacts.get(partnerId) : undefined
  }

  formatTimestamp(timestamp: number): string {
    const now = Date.now()
    const diff = now - timestamp
    const date = new Date(timestamp)

    if (diff < 60000) return "الآن"
    if (diff < 3600000) return `${Math.floor(diff / 60000)} د`
    if (diff < 86400000) {
      return date.toLocaleTimeString("ar-SA", {
        hour: "2-digit",
        minute: "2-digit",
      })
    }
    if (diff < 604800000) {
      const days = [
        "الأحد",
        "الإثنين",
        "الثلاثاء",
        "الأربعاء",
        "الخميس",
        "الجمعة",
        "السبت",
      ]
      return days[date.getDay()]
    }
    return date.toLocaleDateString("ar-SA", { month: "short", day: "numeric" })
  }
}

/** Process-wide singleton used by the StarNet UI. */
export const messagingEngine = MessagingEngine.getInstance()
