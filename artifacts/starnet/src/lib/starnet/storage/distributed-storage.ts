import { logger } from "../core"
/**
 * Distributed Storage Layer
 * Replaces localStorage with truly distributed storage across peers
 * Uses IndexedDB for local persistence + P2P replication
 */

import { sgnProtocolEngine } from "../protocol/sgn-protocol"
import { peerDiscovery } from "../protocol/peer-discovery"
import { cryptoEngine } from "../core"

// ═══════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════

export interface StoredItem {
  key: string
  value: unknown
  hash: string
  timestamp: number
  ttl: number // Time to live in milliseconds (0 = permanent)
  replicas: string[] // Peer IDs that have copies
  version: number
  signature: string
}

export interface ReplicationRequest {
  key: string
  item: StoredItem
  requesterId: string
}

export interface ReplicationStatus {
  key: string
  replicaCount: number
  targetReplicas: number
  lastReplicated: number
}

// ═══════════════════════════════════════════════════════════════
// INDEXEDDB WRAPPER
// ═══════════════════════════════════════════════════════════════

class IndexedDBAdapter {
  private dbName = "starnet_storage"
  private version = 1
  private db: IDBDatabase | null = null

  async open(): Promise<void> {
    if (typeof window === "undefined" || typeof indexedDB === "undefined") {
      logger.log("WARN", "IndexedDB", "Not available in this environment")
      return
    }

    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.version)

      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        this.db = request.result
        resolve()
      }

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result

        // Create object store with indexes
        if (!db.objectStoreNames.contains("items")) {
          const store = db.createObjectStore("items", { keyPath: "key" })
          store.createIndex("timestamp", "timestamp", { unique: false })
          store.createIndex("ttl", "ttl", { unique: false })
          store.createIndex("hash", "hash", { unique: false })
        }
      }
    })
  }

  async get(key: string): Promise<StoredItem | undefined> {
    if (!this.db) return undefined

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction(["items"], "readonly")
      const store = transaction.objectStore("items")
      const request = store.get(key)

      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }

  async put(item: StoredItem): Promise<void> {
    if (!this.db) return

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction(["items"], "readwrite")
      const store = transaction.objectStore("items")
      const request = store.put(item)

      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
  }

  async delete(key: string): Promise<void> {
    if (!this.db) return

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction(["items"], "readwrite")
      const store = transaction.objectStore("items")
      const request = store.delete(key)

      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
  }

  async getAll(): Promise<StoredItem[]> {
    if (!this.db) return []

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction(["items"], "readonly")
      const store = transaction.objectStore("items")
      const request = store.getAll()

      request.onsuccess = () => resolve(request.result || [])
      request.onerror = () => reject(request.error)
    })
  }

  async clear(): Promise<void> {
    if (!this.db) return

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction(["items"], "readwrite")
      const store = transaction.objectStore("items")
      const request = store.clear()

      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
  }
}

// ═══════════════════════════════════════════════════════════════
// DISTRIBUTED STORAGE ENGINE
// ═══════════════════════════════════════════════════════════════

const TARGET_REPLICAS = 3
const REPLICATION_INTERVAL = 60000 // 1 minute
const TTL_CHECK_INTERVAL = 30000 // 30 seconds

class DistributedStorageEngine {
  private idb = new IndexedDBAdapter()
  private initialized = false
  private replicationInterval: NodeJS.Timeout | null = null
  private ttlCheckInterval: NodeJS.Timeout | null = null
  private memoryCache = new Map<string, StoredItem>()

  async initialize(): Promise<void> {
    if (this.initialized) return

    logger.log("INFO", "DistributedStorage", "Initializing...")

    // Open IndexedDB
    await this.idb.open()

    // Load into memory cache
    const items = await this.idb.getAll()
    for (const item of items) {
      this.memoryCache.set(item.key, item)
    }

    // Setup P2P replication handlers
    this.setupReplicationHandlers()

    // Start background tasks
    this.startReplication()
    this.startTTLCheck()

    this.initialized = true
    logger.log("INFO", "DistributedStorage", "Initialized with", [items.length, "items"])
  }

  /**
   * Set item in distributed storage
   */
  async setItem(key: string, value: unknown, options: { ttl?: number; replicate?: boolean } = {}): Promise<void> {
    const serialized = JSON.stringify(value)
    const hash = await cryptoEngine.hash(serialized)

    const item: StoredItem = {
      key,
      value,
      hash,
      timestamp: Date.now(),
      ttl: options.ttl || 0,
      replicas: [],
      version: 1,
      signature: "",
    }

    // Check if item exists and increment version
    const existing = this.memoryCache.get(key)
    if (existing) {
      item.version = existing.version + 1
      item.replicas = existing.replicas
    }

    // Store locally
    this.memoryCache.set(key, item)
    await this.idb.put(item)

    // Replicate to peers if requested
    if (options.replicate !== false) {
      await this.replicateItem(item)
    }

    logger.log("INFO", "DistributedStorage", "Set item:", [key, "version:", item.version])
  }

  /**
   * Get item from distributed storage
   */
  async getItem(key: string): Promise<unknown> {
    // Try memory cache first
    let item = this.memoryCache.get(key)

    // Try IndexedDB
    if (!item) {
      item = await this.idb.get(key)
      if (item) {
        this.memoryCache.set(key, item)
      }
    }

    // Check TTL
    if (item && item.ttl > 0) {
      if (Date.now() - item.timestamp > item.ttl) {
        await this.removeItem(key)
        return undefined
      }
    }

    // Try to fetch from peers if not found locally
    if (!item) {
      item = await this.fetchFromPeers(key)
      if (item) {
        this.memoryCache.set(key, item)
        await this.idb.put(item)
      }
    }

    return item?.value || null
  }

  /**
   * Remove item from storage
   */
  async removeItem(key: string): Promise<void> {
    this.memoryCache.delete(key)
    await this.idb.delete(key)

    // Notify peers about deletion
    await this.broadcastDeletion(key)

    logger.log("INFO", "DistributedStorage", "Removed item:", key)
  }

  /**
   * Clear all storage
   */
  async clear(): Promise<void> {
    this.memoryCache.clear()
    await this.idb.clear()
    logger.log("INFO", "DistributedStorage", "Cleared all storage")
  }

  /**
   * Get all keys
   */
  async keys(): Promise<string[]> {
    const items = await this.idb.getAll()
    return items.map((item) => item.key)
  }

  /**
   * Replicate item to peers
   */
  private async replicateItem(item: StoredItem): Promise<void> {
    const storagePeers = peerDiscovery.findPeersWithCapability("storage")
    const targetPeers = storagePeers.slice(0, TARGET_REPLICAS)

    for (const peer of targetPeers) {
      try {
        await sgnProtocolEngine.sendMessage(
          peer.id,
          "data",
          {
            type: "storage-replicate",
            item,
          },
          { encrypt: true },
        )

        // Add to replicas list
        if (!item.replicas.includes(peer.id)) {
          item.replicas.push(peer.id)
        }
      } catch (error) {
        logger.log("WARN", "DistributedStorage", "Failed to replicate to peer:", peer.id.substring(0, 16))
      }
    }

    // Update item with new replicas
    if (item.replicas.length > 0) {
      this.memoryCache.set(item.key, item)
      await this.idb.put(item)
    }
  }

  /**
   * Fetch item from peers
   */
  private async fetchFromPeers(key: string): Promise<StoredItem | undefined> {
    const storagePeers = peerDiscovery.findPeersWithCapability("storage")

    for (const peer of storagePeers) {
      try {
        const result = await sgnProtocolEngine.sendMessage(
          peer.id,
          "search",
          {
            type: "storage-fetch",
            key,
          },
          { encrypt: true },
        )

        if (result.status === "sent") {
          // In a real implementation, we'd wait for the response
          // For now, return undefined as we don't have synchronous request/response
          logger.log("INFO", "DistributedStorage", "Requested item from peer:", peer.id.substring(0, 16))
        }
      } catch (error) {
        logger.log("WARN", "DistributedStorage", "Failed to fetch from peer:", peer.id.substring(0, 16))
      }
    }

    return undefined
  }

  /**
   * Broadcast deletion to peers
   */
  private async broadcastDeletion(key: string): Promise<void> {
    await sgnProtocolEngine.broadcast("data", {
      type: "storage-delete",
      key,
      timestamp: Date.now(),
    })
  }

  /**
   * Setup P2P replication handlers
   */
  private setupReplicationHandlers(): void {
    // Handle incoming replication requests
    sgnProtocolEngine.onMessage("data", async (message) => {
      const payload = message.payload as any

      if (payload.type === "storage-replicate") {
        const item = payload.item as StoredItem
        this.memoryCache.set(item.key, item)
        await this.idb.put(item)
        logger.log("INFO", "DistributedStorage", "Received replica:", item.key)
      } else if (payload.type === "storage-fetch") {
        const item = this.memoryCache.get(payload.key)
        if (item) {
          await sgnProtocolEngine.sendMessage(
            message.senderId,
            "data",
            {
              type: "storage-fetch-response",
              item,
            },
            { encrypt: true },
          )
        }
      } else if (payload.type === "storage-fetch-response") {
        const item = payload.item as StoredItem
        this.memoryCache.set(item.key, item)
        await this.idb.put(item)
        logger.log("INFO", "DistributedStorage", "Received item from peer:", item.key)
      } else if (payload.type === "storage-delete") {
        await this.removeItem(payload.key)
      }
    })
  }

  /**
   * Start periodic replication
   */
  private startReplication(): void {
    this.replicationInterval = setInterval(async () => {
      const items = Array.from(this.memoryCache.values())

      for (const item of items) {
        // Replicate if under-replicated
        if (item.replicas.length < TARGET_REPLICAS) {
          await this.replicateItem(item)
        }
      }
    }, REPLICATION_INTERVAL)
  }

  /**
   * Start TTL checking
   */
  private startTTLCheck(): void {
    this.ttlCheckInterval = setInterval(async () => {
      const now = Date.now()
      const items = Array.from(this.memoryCache.values())

      for (const item of items) {
        if (item.ttl > 0 && now - item.timestamp > item.ttl) {
          await this.removeItem(item.key)
        }
      }
    }, TTL_CHECK_INTERVAL)
  }

  /**
   * Get replication status
   */
  getReplicationStatus(): ReplicationStatus[] {
    return Array.from(this.memoryCache.values()).map((item) => ({
      key: item.key,
      replicaCount: item.replicas.length,
      targetReplicas: TARGET_REPLICAS,
      lastReplicated: item.timestamp,
    }))
  }

  /**
   * Get storage statistics
   */
  getStats(): {
    totalItems: number
    totalSize: number
    averageReplicas: number
    underReplicated: number
  } {
    const items = Array.from(this.memoryCache.values())

    const totalSize = items.reduce((sum, item) => {
      const size = new Blob([JSON.stringify(item.value)]).size
      return sum + size
    }, 0)

    const averageReplicas =
      items.length > 0 ? items.reduce((sum, item) => sum + item.replicas.length, 0) / items.length : 0

    const underReplicated = items.filter((item) => item.replicas.length < TARGET_REPLICAS).length

    return {
      totalItems: items.length,
      totalSize,
      averageReplicas: Math.round(averageReplicas * 10) / 10,
      underReplicated,
    }
  }

  /**
   * Shutdown storage engine
   */
  shutdown(): void {
    if (this.replicationInterval) {
      clearInterval(this.replicationInterval)
    }
    if (this.ttlCheckInterval) {
      clearInterval(this.ttlCheckInterval)
    }
    this.initialized = false
    logger.log("INFO", "DistributedStorage", "Shutdown complete")
  }
}

// Singleton instance
export const distributedStorage = new DistributedStorageEngine()

// ═══════════════════════════════════════════════════════════════
// COMPATIBILITY LAYER - Drop-in replacement for localStorage
// ═══════════════════════════════════════════════════════════════

export const storage = {
  async setItem(key: string, value: string, ttl?: number): Promise<void> {
    await distributedStorage.setItem(key, value, { ttl })
  },

  async getItem(key: string): Promise<string | null> {
    const value = await distributedStorage.getItem(key)
    return value ? String(value) : null
  },

  async removeItem(key: string): Promise<void> {
    await distributedStorage.removeItem(key)
  },

  async clear(): Promise<void> {
    await distributedStorage.clear()
  },

  async key(index: number): Promise<string | null> {
    const keys = await distributedStorage.keys()
    return keys[index] || null
  },

  async length(): Promise<number> {
    const keys = await distributedStorage.keys()
    return keys.length
  },
}
