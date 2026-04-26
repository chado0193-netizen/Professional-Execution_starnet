/**
 * ═══════════════════════════════════════════════════════════════
 * Distributed Storage Engine
 * ═══════════════════════════════════════════════════════════════
 *
 * `localStorage`-style API backed by IndexedDB locally and replicated
 * across the SGN peer mesh. Three layers cooperate:
 *
 *   - In-memory cache  — fast hot path for `getItem`
 *   - IndexedDB        — durable per-browser persistence (see {@link IndexedDBAdapter})
 *   - SGN replication  — peer-to-peer copies for survivability
 *
 * Implementation is split for readability:
 *   - `distributed-storage-types.ts` — types, message contracts, tunables
 *   - `distributed-storage-idb.ts`   — IndexedDB wrapper
 *   - `distributed-storage.ts`       — this file — engine + singleton + shim
 */

import { cryptoEngine, logger } from "../core"
import { peerDiscovery } from "../protocol/peer-discovery"
import { sgnProtocolEngine } from "../protocol/sgn-protocol"

import { IndexedDBAdapter } from "./distributed-storage-idb"
import {
  REPLICATION_INTERVAL_MS,
  TARGET_REPLICAS,
  TTL_CHECK_INTERVAL_MS,
  isStorageMessage,
  type ReplicationStatus,
  type SetItemOptions,
  type StorageStats,
  type StoredItem,
} from "./distributed-storage-types"

// Re-export the type surface so existing imports
// `from "@/lib/starnet/storage/distributed-storage"` keep working.
export type {
  ReplicationRequest,
  ReplicationStatus,
  SetItemOptions,
  StorageStats,
  StoredItem,
} from "./distributed-storage-types"

// ═══════════════════════════════════════════════════════════════
// ENGINE
// ═══════════════════════════════════════════════════════════════

class DistributedStorageEngine {
  private idb = new IndexedDBAdapter()
  private initialized = false
  private replicationInterval: ReturnType<typeof setInterval> | null = null
  private ttlCheckInterval: ReturnType<typeof setInterval> | null = null
  private memoryCache = new Map<string, StoredItem>()

  // ============================================
  // LIFECYCLE
  // ============================================

  async initialize(): Promise<void> {
    if (this.initialized) return

    logger.log("INFO", "DistributedStorage", "Initializing...")

    await this.idb.open()

    // Hydrate the in-memory cache from disk.
    const items = await this.idb.getAll()
    for (const item of items) {
      this.memoryCache.set(item.key, item)
    }

    this.setupReplicationHandlers()
    this.startReplication()
    this.startTTLCheck()

    this.initialized = true
    logger.log("INFO", "DistributedStorage", "Initialized with", [items.length, "items"])
  }

  shutdown(): void {
    if (this.replicationInterval) clearInterval(this.replicationInterval)
    if (this.ttlCheckInterval) clearInterval(this.ttlCheckInterval)
    this.replicationInterval = null
    this.ttlCheckInterval = null
    this.initialized = false
    logger.log("INFO", "DistributedStorage", "Shutdown complete")
  }

  // ============================================
  // PUBLIC CRUD
  // ============================================

  /** Persist `value` under `key`, replicating to peers by default. */
  async setItem(key: string, value: unknown, options: SetItemOptions = {}): Promise<void> {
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

    // Bump version + carry over existing replica list.
    const existing = this.memoryCache.get(key)
    if (existing) {
      item.version = existing.version + 1
      item.replicas = existing.replicas
    }

    this.memoryCache.set(key, item)
    await this.idb.put(item)

    if (options.replicate !== false) {
      await this.replicateItem(item)
    }

    logger.log("INFO", "DistributedStorage", "Set item:", [key, "version:", item.version])
  }

  /**
   * Read `key`. Returns the stored value, or `null` if absent / expired.
   * Cache fall-through order: memory → IndexedDB → peers.
   */
  async getItem(key: string): Promise<unknown> {
    let item = this.memoryCache.get(key)

    if (!item) {
      item = await this.idb.get(key)
      if (item) this.memoryCache.set(key, item)
    }

    // Honour TTL on the read path.
    if (item && item.ttl > 0 && Date.now() - item.timestamp > item.ttl) {
      await this.removeItem(key)
      return undefined
    }

    if (!item) {
      item = await this.fetchFromPeers(key)
      if (item) {
        this.memoryCache.set(key, item)
        await this.idb.put(item)
      }
    }

    return item?.value || null
  }

  async removeItem(key: string): Promise<void> {
    this.memoryCache.delete(key)
    await this.idb.delete(key)
    await this.broadcastDeletion(key)
    logger.log("INFO", "DistributedStorage", "Removed item:", key)
  }

  async clear(): Promise<void> {
    this.memoryCache.clear()
    await this.idb.clear()
    logger.log("INFO", "DistributedStorage", "Cleared all storage")
  }

  async keys(): Promise<string[]> {
    const items = await this.idb.getAll()
    return items.map((item) => item.key)
  }

  // ============================================
  // REPLICATION (private)
  // ============================================

  private async replicateItem(item: StoredItem): Promise<void> {
    const storagePeers = peerDiscovery.findPeersWithCapability("storage")
    const targetPeers = storagePeers.slice(0, TARGET_REPLICAS)

    for (const peer of targetPeers) {
      try {
        await sgnProtocolEngine.sendMessage(
          peer.id,
          "data",
          { type: "storage-replicate", item },
          { encrypt: true },
        )
        if (!item.replicas.includes(peer.id)) {
          item.replicas.push(peer.id)
        }
      } catch {
        logger.log(
          "WARN",
          "DistributedStorage",
          "Failed to replicate to peer:",
          peer.id.substring(0, 16),
        )
      }
    }

    if (item.replicas.length > 0) {
      this.memoryCache.set(item.key, item)
      await this.idb.put(item)
    }
  }

  private async fetchFromPeers(key: string): Promise<StoredItem | undefined> {
    const storagePeers = peerDiscovery.findPeersWithCapability("storage")

    for (const peer of storagePeers) {
      try {
        const result = await sgnProtocolEngine.sendMessage(
          peer.id,
          "search",
          { type: "storage-fetch", key },
          { encrypt: true },
        )
        if (result.status === "sent") {
          // TODO(production): wait for the corresponding `storage-fetch-response`
          // via a request/response correlation id rather than fire-and-forget.
          logger.log(
            "INFO",
            "DistributedStorage",
            "Requested item from peer:",
            peer.id.substring(0, 16),
          )
        }
      } catch {
        logger.log(
          "WARN",
          "DistributedStorage",
          "Failed to fetch from peer:",
          peer.id.substring(0, 16),
        )
      }
    }

    return undefined
  }

  private async broadcastDeletion(key: string): Promise<void> {
    await sgnProtocolEngine.broadcast("data", {
      type: "storage-delete",
      key,
      timestamp: Date.now(),
    })
  }

  /**
   * Wire the SGN `data` channel to handle the four storage message
   * variants. All payloads are validated through {@link isStorageMessage}
   * — anything else is silently ignored, never coerced.
   */
  private setupReplicationHandlers(): void {
    sgnProtocolEngine.onMessage("data", async (message) => {
      const payload = message.payload
      if (!isStorageMessage(payload)) return

      switch (payload.type) {
        case "storage-replicate": {
          this.memoryCache.set(payload.item.key, payload.item)
          await this.idb.put(payload.item)
          logger.log("INFO", "DistributedStorage", "Received replica:", payload.item.key)
          return
        }
        case "storage-fetch": {
          const item = this.memoryCache.get(payload.key)
          if (item) {
            await sgnProtocolEngine.sendMessage(
              message.senderId,
              "data",
              { type: "storage-fetch-response", item },
              { encrypt: true },
            )
          }
          return
        }
        case "storage-fetch-response": {
          this.memoryCache.set(payload.item.key, payload.item)
          await this.idb.put(payload.item)
          logger.log(
            "INFO",
            "DistributedStorage",
            "Received item from peer:",
            payload.item.key,
          )
          return
        }
        case "storage-delete": {
          await this.removeItem(payload.key)
          return
        }
      }
    })
  }

  // ============================================
  // BACKGROUND TASKS (private)
  // ============================================

  private startReplication(): void {
    this.replicationInterval = setInterval(async () => {
      const items = Array.from(this.memoryCache.values())
      for (const item of items) {
        if (item.replicas.length < TARGET_REPLICAS) {
          await this.replicateItem(item)
        }
      }
    }, REPLICATION_INTERVAL_MS)
  }

  private startTTLCheck(): void {
    this.ttlCheckInterval = setInterval(async () => {
      const now = Date.now()
      const items = Array.from(this.memoryCache.values())
      for (const item of items) {
        if (item.ttl > 0 && now - item.timestamp > item.ttl) {
          await this.removeItem(item.key)
        }
      }
    }, TTL_CHECK_INTERVAL_MS)
  }

  // ============================================
  // INSPECTORS
  // ============================================

  getReplicationStatus(): ReplicationStatus[] {
    return Array.from(this.memoryCache.values()).map((item) => ({
      key: item.key,
      replicaCount: item.replicas.length,
      targetReplicas: TARGET_REPLICAS,
      lastReplicated: item.timestamp,
    }))
  }

  getStats(): StorageStats {
    const items = Array.from(this.memoryCache.values())

    const totalSize = items.reduce(
      (sum, item) => sum + new Blob([JSON.stringify(item.value)]).size,
      0,
    )
    const averageReplicas =
      items.length > 0
        ? items.reduce((sum, item) => sum + item.replicas.length, 0) / items.length
        : 0
    const underReplicated = items.filter(
      (item) => item.replicas.length < TARGET_REPLICAS,
    ).length

    return {
      totalItems: items.length,
      totalSize,
      averageReplicas: Math.round(averageReplicas * 10) / 10,
      underReplicated,
    }
  }
}

/** Process-wide singleton. */
export const distributedStorage = new DistributedStorageEngine()

// ═══════════════════════════════════════════════════════════════
// COMPATIBILITY LAYER — drop-in replacement for `localStorage`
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
