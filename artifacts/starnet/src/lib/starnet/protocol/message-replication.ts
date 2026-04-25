import { logger } from "../core"
/**
 * Message Replication Protocol
 * Ensures messages are replicated across network for reliability
 * Implements TTL-based expiration
 */

import { sgnProtocolEngine } from "./sgn-protocol"
import { peerDiscovery } from "./peer-discovery"
import { distributedStorage } from "../storage/distributed-storage"
import { cryptoEngine } from "../core"

// ═══════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════

export interface ReplicatedMessage {
  id: string
  content: unknown
  senderId: string
  receiverId: string
  timestamp: number
  ttl: number // Time to live in milliseconds
  expiresAt: number
  replicaCount: number
  replicas: string[] // Peer IDs holding replicas
  hash: string
  signature: string
}

export interface ReplicationRequest {
  messageId: string
  message: ReplicatedMessage
  requesterId: string
  priority: "low" | "normal" | "high"
}

export interface ReplicationAck {
  messageId: string
  peerId: string
  timestamp: number
  success: boolean
}

export interface MessageGossip {
  messageIds: string[]
  fromPeer: string
  timestamp: number
}

// ═══════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════

const TARGET_REPLICAS = 3
const MIN_REPLICAS = 2
const REPLICATION_TIMEOUT = 5000 // 5 seconds
const GOSSIP_INTERVAL = 30000 // 30 seconds
const TTL_CHECK_INTERVAL = 10000 // 10 seconds
const MAX_MESSAGE_AGE = 30 * 24 * 60 * 60 * 1000 // 30 days

// ═══════════════════════════════════════════════════════════════
// MESSAGE REPLICATION ENGINE
// ═══════════════════════════════════════════════════════════════

class MessageReplicationEngine {
  private messages = new Map<string, ReplicatedMessage>()
  private replicationQueue: ReplicatedMessage[] = []
  private gossipInterval: NodeJS.Timeout | null = null
  private ttlCheckInterval: NodeJS.Timeout | null = null
  private pendingReplications = new Map<string, number>()

  async initialize(): Promise<void> {
    logger.log("INFO", "MessageReplication", "Initializing...")

    // Load existing messages from storage
    await this.loadMessages()

    // Setup message handlers
    this.setupMessageHandlers()

    // Start background tasks
    this.startGossip()
    this.startTTLCheck()

    logger.log("INFO", "MessageReplication", "Initialized")
  }

  /**
   * Store and replicate a message
   */
  async replicateMessage(
    content: unknown,
    senderId: string,
    receiverId: string,
    ttl: number = MAX_MESSAGE_AGE,
  ): Promise<ReplicatedMessage> {
    const timestamp = Date.now()
    const messageId = await cryptoEngine.hash(JSON.stringify({ content, senderId, receiverId, timestamp }))

    const message: ReplicatedMessage = {
      id: messageId,
      content,
      senderId,
      receiverId,
      timestamp,
      ttl,
      expiresAt: timestamp + ttl,
      replicaCount: 0,
      replicas: [],
      hash: await cryptoEngine.hash(JSON.stringify(content)),
      signature: "",
    }

    // Store locally first
    this.messages.set(messageId, message)
    await this.saveMessage(message)

    // Add to replication queue
    this.replicationQueue.push(message)

    // Start replication
    await this.performReplication(message)

    logger.log("INFO", "MessageReplication", "Replicated message:", messageId.substring(0, 16))

    return message
  }

  /**
   * Retrieve a message by ID
   */
  async getMessage(messageId: string): Promise<ReplicatedMessage | null | undefined> {
    // Check local storage
    let message = this.messages.get(messageId)

    if (!message) {
      // Try to load from distributed storage
      const stored = (await distributedStorage.getItem(`msg:${messageId}`)) as ReplicatedMessage | null | undefined
      message = stored || undefined

      if (message) {
        this.messages.set(messageId, message)
      }
    }

    // Check TTL
    if (message && this.hasExpired(message)) {
      await this.deleteMessage(messageId)
      return undefined
    }

    // If not found locally, request from peers
    if (!message) {
      message = await this.requestFromPeers(messageId)
    }

    return message || undefined
  }

  /**
   * Delete a message
   */
  async deleteMessage(messageId: string): Promise<void> {
    this.messages.delete(messageId)
    await distributedStorage.removeItem(`msg:${messageId}`)

    // Broadcast deletion to replicas
    const message = this.messages.get(messageId)
    if (message) {
      for (const peerId of message.replicas) {
        try {
          await sgnProtocolEngine.sendMessage(peerId, "data", {
            type: "message-delete",
            messageId,
            timestamp: Date.now(),
          })
        } catch (error) {
          logger.log("WARN", "MessageReplication", "Failed to notify peer of deletion:", peerId.substring(0, 16))
        }
      }
    }

    logger.log("INFO", "MessageReplication", "Deleted message:", messageId.substring(0, 16))
  }

  /**
   * Get replication status for a message
   */
  getReplicationStatus(messageId: string): {
    messageId: string
    replicaCount: number
    targetReplicas: number
    isFullyReplicated: boolean
    expiresIn: number
  } | null {
    const message = this.messages.get(messageId)
    if (!message) return null

    return {
      messageId,
      replicaCount: message.replicaCount,
      targetReplicas: TARGET_REPLICAS,
      isFullyReplicated: message.replicaCount >= TARGET_REPLICAS,
      expiresIn: Math.max(0, message.expiresAt - Date.now()),
    }
  }

  /**
   * Perform replication to peers
   */
  private async performReplication(message: ReplicatedMessage): Promise<void> {
    // Get available storage peers
    const storagePeers = peerDiscovery.findPeersWithCapability("storage")

    if (storagePeers.length === 0) {
      logger.log("WARN", "MessageReplication", "No storage peers available")
      return
    }

    // Select peers that don't already have the message
    const targetPeers = storagePeers
      .filter((peer) => !message.replicas.includes(peer.id))
      .slice(0, TARGET_REPLICAS - message.replicaCount)

    const replicationPromises = targetPeers.map(async (peer) => {
      try {
        const request: ReplicationRequest = {
          messageId: message.id,
          message,
          requesterId: sgnProtocolEngine.getPeerId()?.id || "",
          priority: "normal",
        }

        const result = await sgnProtocolEngine.sendMessage(peer.id, "data", {
          type: "message-replicate",
          request,
        })

        if (result.status === "sent") {
          message.replicas.push(peer.id)
          message.replicaCount++
          await this.saveMessage(message)

          logger.log("INFO", "MessageReplication", "Replicated to peer:", peer.id.substring(0, 16))
          return true
        }

        return false
      } catch (error) {
        logger.log("WARN", "MessageReplication", "Failed to replicate to peer:", peer.id.substring(0, 16))
        return false
      }
    })

    await Promise.allSettled(replicationPromises)

    // Track pending replications
    if (message.replicaCount < MIN_REPLICAS) {
      this.pendingReplications.set(message.id, Date.now())
    } else {
      this.pendingReplications.delete(message.id)
    }
  }

  /**
   * Request message from peers
   */
  private async requestFromPeers(messageId: string): Promise<ReplicatedMessage | undefined> {
    const storagePeers = peerDiscovery.findPeersWithCapability("storage")

    for (const peer of storagePeers) {
      try {
        await sgnProtocolEngine.sendMessage(peer.id, "search", {
          type: "message-fetch",
          messageId,
        })

        // In real implementation, wait for response with timeout
        logger.log("INFO", "MessageReplication", "Requested message from peer:", peer.id.substring(0, 16))
      } catch (error) {
        logger.log("WARN", "MessageReplication", "Failed to request from peer:", peer.id.substring(0, 16))
      }
    }

    return undefined
  }

  /**
   * Setup message handlers
   */
  private setupMessageHandlers(): void {
    // Handle replication requests
    sgnProtocolEngine.onMessage("data", async (message) => {
      const payload = message.payload as any

      if (payload.type === "message-replicate") {
        const request = payload.request as ReplicationRequest
        await this.handleReplicationRequest(request, message.senderId)
      } else if (payload.type === "message-fetch") {
        await this.handleFetchRequest(payload.messageId, message.senderId)
      } else if (payload.type === "message-fetch-response") {
        await this.handleFetchResponse(payload.message as ReplicatedMessage)
      } else if (payload.type === "message-delete") {
        await this.deleteMessage(payload.messageId)
      } else if (payload.type === "message-gossip") {
        await this.handleGossip(payload as MessageGossip)
      }
    })
  }

  /**
   * Handle incoming replication request
   */
  private async handleReplicationRequest(request: ReplicationRequest, fromPeer: string): Promise<void> {
    const { message } = request

    // Check if we already have it
    if (this.messages.has(message.id)) {
      logger.log("INFO", "MessageReplication", "Already have message:", message.id.substring(0, 16))
      return
    }

    // Check TTL
    if (this.hasExpired(message)) {
      logger.log("INFO", "MessageReplication", "Message expired, not storing")
      return
    }

    // Store the message
    this.messages.set(message.id, message)
    await this.saveMessage(message)

    // Send acknowledgment
    const ack: ReplicationAck = {
      messageId: message.id,
      peerId: sgnProtocolEngine.getPeerId()?.id || "",
      timestamp: Date.now(),
      success: true,
    }

    await sgnProtocolEngine.sendMessage(fromPeer, "data", {
      type: "replication-ack",
      ack,
    })

    logger.log("INFO", "MessageReplication", "Stored replica:", message.id.substring(0, 16))
  }

  /**
   * Handle fetch request
   */
  private async handleFetchRequest(messageId: string, fromPeer: string): Promise<void> {
    const message = this.messages.get(messageId)

    if (message && !this.hasExpired(message)) {
      await sgnProtocolEngine.sendMessage(fromPeer, "data", {
        type: "message-fetch-response",
        message,
      })

      logger.log("INFO", "MessageReplication", "Sent message to peer:", fromPeer.substring(0, 16))
    }
  }

  /**
   * Handle fetch response
   */
  private async handleFetchResponse(message: ReplicatedMessage): Promise<void> {
    if (!this.messages.has(message.id) && !this.hasExpired(message)) {
      this.messages.set(message.id, message)
      await this.saveMessage(message)

      logger.log("INFO", "MessageReplication", "Received message from peer:", message.id.substring(0, 16))
    }
  }

  /**
   * Handle gossip
   */
  private async handleGossip(gossip: MessageGossip): Promise<void> {
    // Check which messages we're missing
    const missingIds = gossip.messageIds.filter((id) => !this.messages.has(id))

    if (missingIds.length > 0) {
      logger.log("INFO", "MessageReplication", "Missing", [missingIds.length, "messages, requesting..."])

      for (const messageId of missingIds) {
        await this.requestFromPeers(messageId)
      }
    }
  }

  /**
   * Start gossip protocol
   */
  private startGossip(): void {
    this.gossipInterval = setInterval(async () => {
      const messageIds = Array.from(this.messages.keys()).slice(-50) // Last 50 messages

      if (messageIds.length === 0) return

      const gossip: MessageGossip = {
        messageIds,
        fromPeer: sgnProtocolEngine.getPeerId()?.id || "",
        timestamp: Date.now(),
      }

      // Send to random peers
      const peers = peerDiscovery.getPeers().slice(0, 3)
      for (const peer of peers) {
        try {
          await sgnProtocolEngine.sendMessage(peer.id, "data", {
            type: "message-gossip",
            ...gossip,
          })
        } catch (error) {
          // Ignore
        }
      }
    }, GOSSIP_INTERVAL)
  }

  /**
   * Start TTL checking
   */
  private startTTLCheck(): void {
    this.ttlCheckInterval = setInterval(async () => {
      const now = Date.now()
      const expiredMessages: string[] = []

      for (const [messageId, message] of this.messages) {
        if (this.hasExpired(message)) {
          expiredMessages.push(messageId)
        }
      }

      // Delete expired messages
      for (const messageId of expiredMessages) {
        await this.deleteMessage(messageId)
        logger.log("INFO", "MessageReplication", "Expired message:", messageId.substring(0, 16))
      }

      // Retry pending replications
      for (const [messageId, timestamp] of this.pendingReplications) {
        if (now - timestamp > REPLICATION_TIMEOUT) {
          const message = this.messages.get(messageId)
          if (message) {
            await this.performReplication(message)
          }
        }
      }
    }, TTL_CHECK_INTERVAL)
  }

  /**
   * Check if message has expired
   */
  private hasExpired(message: ReplicatedMessage): boolean {
    return Date.now() > message.expiresAt
  }

  /**
   * Save message to storage
   */
  private async saveMessage(message: ReplicatedMessage): Promise<void> {
    const ttl = message.expiresAt - Date.now()
    if (ttl > 0) {
      await distributedStorage.setItem(`msg:${message.id}`, message, {
        ttl,
        replicate: false, // We handle replication manually
      })
    }
  }

  /**
   * Load messages from storage
   */
  private async loadMessages(): Promise<void> {
    // Messages are loaded on-demand from distributed storage
    logger.log("INFO", "MessageReplication", "Ready to load messages on demand")
  }

  /**
   * Get statistics
   */
  getStats(): {
    totalMessages: number
    replicatedMessages: number
    pendingReplications: number
    averageReplicaCount: number
  } {
    const messages = Array.from(this.messages.values())
    const replicatedMessages = messages.filter((m) => m.replicaCount >= MIN_REPLICAS).length

    const averageReplicaCount =
      messages.length > 0 ? messages.reduce((sum, m) => sum + m.replicaCount, 0) / messages.length : 0

    return {
      totalMessages: messages.length,
      replicatedMessages,
      pendingReplications: this.pendingReplications.size,
      averageReplicaCount: Math.round(averageReplicaCount * 10) / 10,
    }
  }

  /**
   * Shutdown
   */
  shutdown(): void {
    if (this.gossipInterval) {
      clearInterval(this.gossipInterval)
    }
    if (this.ttlCheckInterval) {
      clearInterval(this.ttlCheckInterval)
    }
    logger.log("INFO", "MessageReplication", "Shutdown complete")
  }
}

export const messageReplicationEngine = new MessageReplicationEngine()
