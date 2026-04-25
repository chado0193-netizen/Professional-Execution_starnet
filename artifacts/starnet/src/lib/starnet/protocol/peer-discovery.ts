import { distributedSignaling } from "./signaling"
import { sgnProtocolEngine } from "./sgn-protocol"
import { logger } from "../core"

// Types
export interface DiscoveredPeer {
  id: string
  publicKey: string
  address: string
  port: number
  reputation: number
  lastSeen: number
  latency: number
  capabilities: PeerCapability[]
  zone: string
}

export type PeerCapability = "relay" | "storage" | "search" | "bridge" | "validator"

export interface DiscoveryConfig {
  maxPeers: number
  minPeers: number
  discoveryInterval: number
  bootstrapNodes: string[]
  enableDHT: boolean
  enableMDNS: boolean
}

export interface RoutingTableEntry {
  peerId: string
  distance: number
  lastContact: number
  failureCount: number
}

// Constants
const K_BUCKET_SIZE = 20
const ALPHA = 3 // Parallel lookups
const PEER_TIMEOUT = 30000
const DISCOVERY_ROUND_INTERVAL = 15000
const PING_INTERVAL = 10000

class PeerDiscoveryEngine {
  private localPeerId = ""
  private discoveredPeers: Map<string, DiscoveredPeer> = new Map()
  private routingTable: Map<number, RoutingTableEntry[]> = new Map()
  private config: DiscoveryConfig
  private discoveryInterval: NodeJS.Timeout | null = null
  private pingInterval: NodeJS.Timeout | null = null
  private isRunning = false
  private onPeerDiscovered: ((peer: DiscoveredPeer) => void)[] = []
  private onPeerLost: ((peerId: string) => void)[] = []
  private peerLatencyMap: Map<string, number[]> = new Map()

  constructor() {
    this.config = {
      maxPeers: 50,
      minPeers: 5,
      discoveryInterval: DISCOVERY_ROUND_INTERVAL,
      bootstrapNodes: [], // Empty by default - will discover from DHT
      enableDHT: true,
      enableMDNS: false, // Disabled for now - focus on DHT
    }

    // Initialize k-buckets (256 buckets for SHA-256)
    for (let i = 0; i < 256; i++) {
      this.routingTable.set(i, [])
    }
  }

  /**
   * Initialize peer discovery
   */
  async initialize(peerId: string, config?: Partial<DiscoveryConfig>): Promise<void> {
    this.localPeerId = peerId
    if (config) {
      this.config = { ...this.config, ...config }
    }

    logger.log("INFO", "PeerDiscovery", "Initializing with peer ID:", peerId.substring(0, 16))
  }

  /**
   * Start peer discovery process
   */
  async start(): Promise<void> {
    if (this.isRunning) return
    this.isRunning = true

    logger.log("INFO", "PeerDiscovery", "Starting real P2P discovery...")

    await this.discoverFromDHT()

    // Start periodic discovery
    this.discoveryInterval = setInterval(async () => {
      await this.runDiscoveryRound()
    }, this.config.discoveryInterval)

    // Start ping monitoring
    this.pingInterval = setInterval(async () => {
      await this.pingAllPeers()
    }, PING_INTERVAL)

    // Initial discovery round
    await this.runDiscoveryRound()
  }

  /**
   * Stop peer discovery
   */
  stop(): void {
    this.isRunning = false
    if (this.discoveryInterval) {
      clearInterval(this.discoveryInterval)
      this.discoveryInterval = null
    }
    if (this.pingInterval) {
      clearInterval(this.pingInterval)
      this.pingInterval = null
    }
    logger.log("INFO", "PeerDiscovery", "Stopped")
  }

  private async discoverFromDHT(): Promise<void> {
    try {
      logger.log("INFO", "PeerDiscovery", "Discovering peers from DHT...")
      const announcements = await distributedSignaling.discoverPeers()

      for (const announcement of announcements) {
        // Skip self
        if (announcement.peerId === this.localPeerId) continue

        const peer: DiscoveredPeer = {
          id: announcement.peerId,
          publicKey: JSON.stringify(announcement.publicKey),
          address: announcement.endpoint || `peer://${announcement.peerId.substring(0, 16)}`,
          port: 0,
          reputation: 50, // Start with neutral reputation
          lastSeen: announcement.timestamp,
          latency: 0,
          capabilities: this.mapCapabilities(announcement.capabilities),
          zone: "dht",
        }

        this.addPeer(peer)
      }

      logger.log("INFO", "PeerDiscovery", "Discovered", [announcements.length, "peers from DHT"])
    } catch (error) {
      logger.log("WARN", "PeerDiscovery", "Failed to discover from DHT:", error)
    }
  }

  private mapCapabilities(caps: string[]): PeerCapability[] {
    const mapped: PeerCapability[] = []
    for (const cap of caps) {
      if (cap === "storage") mapped.push("storage")
      else if (cap === "webrtc") mapped.push("relay")
      else if (cap === "messaging") mapped.push("relay")
    }
    // Add default capabilities if empty
    if (mapped.length === 0) mapped.push("relay")
    return mapped
  }

  /**
   * Run a discovery round
   */
  private async runDiscoveryRound(): Promise<void> {
    // Prune stale peers first
    this.pruneStale()

    // Rediscover from DHT if we're below minimum
    if (this.discoveredPeers.size < this.config.minPeers) {
      await this.discoverFromDHT()
    }

    const connectedPeers = sgnProtocolEngine.getConnectedPeers()

    for (const connection of connectedPeers.slice(0, ALPHA)) {
      try {
        // Request peer list via SGN
        await this.requestPeersFromConnection(connection.peerId)
      } catch (error) {
        logger.log("WARN", "PeerDiscovery", "Failed to request peers from:", connection.peerId.substring(0, 16))
      }
    }

    // Try to connect to discovered but unconnected peers
    await this.connectToUnconnectedPeers()
  }

  private async requestPeersFromConnection(peerId: string): Promise<void> {
    // Send peer request message
    await sgnProtocolEngine.sendMessage(peerId, "search", {
      type: "peer-list-request",
      requesterId: this.localPeerId,
    })

    // In a real implementation, we'd wait for a response
    // For now, the peer would respond with their known peers
  }

  private async connectToUnconnectedPeers(): Promise<void> {
    const connectedPeerIds = new Set(sgnProtocolEngine.getConnectedPeers().map((p) => p.peerId))

    const unconnectedPeers = Array.from(this.discoveredPeers.values()).filter(
      (peer) => !connectedPeerIds.has(peer.id) && Date.now() - peer.lastSeen < PEER_TIMEOUT,
    )

    // Try to connect to up to ALPHA unconnected peers
    for (const peer of unconnectedPeers.slice(0, ALPHA)) {
      try {
        logger.log("INFO", "PeerDiscovery", "Attempting connection to:", peer.id.substring(0, 16))
        await sgnProtocolEngine.connectToPeer(peer.id)
        // Update last seen on successful connection attempt
        peer.lastSeen = Date.now()
      } catch (error) {
        logger.log("WARN", "PeerDiscovery", "Failed to connect to peer:", peer.id.substring(0, 16))
        // Don't remove yet, will be pruned if stays stale
      }
    }
  }

  private async pingAllPeers(): Promise<void> {
    const connectedPeers = sgnProtocolEngine.getConnectedPeers()

    for (const connection of connectedPeers) {
      const startTime = Date.now()

      // Ping via SGN protocol (already built-in)
      await sgnProtocolEngine.sendMessage(connection.peerId, "ping", { timestamp: startTime })

      // Update latency from connection stats
      const peer = this.discoveredPeers.get(connection.peerId)
      if (peer) {
        peer.latency = connection.latency
        peer.lastSeen = Date.now()

        // Track latency history
        const history = this.peerLatencyMap.get(connection.peerId) || []
        history.push(connection.latency)
        if (history.length > 10) history.shift() // Keep last 10
        this.peerLatencyMap.set(connection.peerId, history)

        // Update reputation based on latency stability
        this.updateReputation(peer, connection)
      }
    }
  }

  private updateReputation(peer: DiscoveredPeer, connection: { latency: number; status: string }): void {
    const latencyHistory = this.peerLatencyMap.get(peer.id) || []

    // Good: low latency, stable connection
    if (connection.latency < 100 && connection.status === "connected") {
      peer.reputation = Math.min(100, peer.reputation + 1)
    }
    // Fair: medium latency
    else if (connection.latency < 300) {
      peer.reputation = Math.max(30, peer.reputation - 0.5)
    }
    // Poor: high latency or unstable
    else {
      peer.reputation = Math.max(0, peer.reputation - 2)
    }

    // Bonus for consistency
    if (latencyHistory.length >= 5) {
      const variance = this.calculateVariance(latencyHistory)
      if (variance < 50) {
        // Low variance = stable
        peer.reputation = Math.min(100, peer.reputation + 2)
      }
    }
  }

  private calculateVariance(values: number[]): number {
    if (values.length === 0) return 0
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / values.length
    return Math.sqrt(variance)
  }

  /**
   * Add a peer to the discovered list
   */
  private addPeer(peer: DiscoveredPeer): void {
    if (peer.id === this.localPeerId) return
    if (this.discoveredPeers.size >= this.config.maxPeers) return

    // Check if peer already exists
    const existing = this.discoveredPeers.get(peer.id)
    if (existing) {
      // Update existing peer info
      existing.lastSeen = Date.now()
      existing.capabilities = peer.capabilities
      return
    }

    this.discoveredPeers.set(peer.id, peer)
    this.updateRoutingTable(peer)

    // Notify listeners
    this.onPeerDiscovered.forEach((cb) => cb(peer))

    logger.log("INFO", "PeerDiscovery", "Added peer:", [peer.id.substring(0, 16), "Total:", this.discoveredPeers.size])
  }

  /**
   * Update routing table with peer
   */
  private updateRoutingTable(peer: DiscoveredPeer): void {
    if (!this.config.enableDHT) return

    const distance = this.calculateDistance(this.localPeerId, peer.id)
    const bucketIndex = this.getBucketIndex(distance)

    const bucket = this.routingTable.get(bucketIndex) || []

    // Check if peer already in bucket
    const existingIndex = bucket.findIndex((e) => e.peerId === peer.id)
    if (existingIndex >= 0) {
      // Move to end (most recently seen)
      const entry = bucket.splice(existingIndex, 1)[0]
      entry.lastContact = Date.now()
      entry.failureCount = 0
      bucket.push(entry)
    } else if (bucket.length < K_BUCKET_SIZE) {
      // Add new entry
      bucket.push({
        peerId: peer.id,
        distance,
        lastContact: Date.now(),
        failureCount: 0,
      })
    } else {
      // Bucket full - evict least reliable peer
      const leastReliable = bucket.reduce((min, entry) =>
        entry.failureCount > min.failureCount || entry.lastContact < min.lastContact ? entry : min,
      )

      const idx = bucket.indexOf(leastReliable)
      if (idx >= 0) {
        bucket.splice(idx, 1)
        bucket.push({
          peerId: peer.id,
          distance,
          lastContact: Date.now(),
          failureCount: 0,
        })
      }
    }

    this.routingTable.set(bucketIndex, bucket)
  }

  /**
   * Calculate XOR distance between two peer IDs
   */
  private calculateDistance(id1: string, id2: string): number {
    // XOR-based distance for Kademlia DHT
    let distance = 0
    const minLen = Math.min(id1.length, id2.length)

    for (let i = 0; i < minLen; i++) {
      const char1 = id1.charCodeAt(i)
      const char2 = id2.charCodeAt(i)
      distance = (distance << 8) | (char1 ^ char2)
    }

    return distance >>> 0 // Convert to unsigned 32-bit
  }

  /**
   * Get bucket index for a distance
   */
  private getBucketIndex(distance: number): number {
    if (distance === 0) return 0

    // Count leading zeros to determine bucket
    let index = 0
    let temp = distance

    while (temp > 0 && index < 255) {
      temp = temp >>> 1
      index++
    }

    return Math.min(index, 255)
  }

  /**
   * Prune stale peers
   */
  private pruneStale(): void {
    const now = Date.now()
    const staleThreshold = PEER_TIMEOUT * 2

    for (const [peerId, peer] of this.discoveredPeers) {
      if (now - peer.lastSeen > staleThreshold) {
        this.discoveredPeers.delete(peerId)
        this.peerLatencyMap.delete(peerId)
        this.onPeerLost.forEach((cb) => cb(peerId))
        logger.log("INFO", "PeerDiscovery", "Removed stale peer:", peerId.substring(0, 16))
      }
    }
  }

  /**
   * Find closest peers to a target ID (Kademlia lookup)
   */
  findClosestPeers(targetId: string, count = 10): DiscoveredPeer[] {
    const peers = Array.from(this.discoveredPeers.values())

    return peers
      .map((peer) => ({
        peer,
        distance: this.calculateDistance(targetId, peer.id),
      }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, count)
      .map((item) => item.peer)
  }

  /**
   * Find peers with specific capability
   */
  findPeersWithCapability(capability: PeerCapability): DiscoveredPeer[] {
    return Array.from(this.discoveredPeers.values()).filter((peer) => peer.capabilities.includes(capability))
  }

  /**
   * Get all discovered peers
   */
  getPeers(): DiscoveredPeer[] {
    return Array.from(this.discoveredPeers.values())
  }

  /**
   * Get peer by ID
   */
  getPeer(peerId: string): DiscoveredPeer | undefined {
    return this.discoveredPeers.get(peerId)
  }

  /**
   * Get discovery statistics
   */
  getStats(): {
    totalPeers: number
    activePeers: number
    connectedPeers: number
    capabilities: Record<PeerCapability, number>
    averageLatency: number
    averageReputation: number
  } {
    const peers = Array.from(this.discoveredPeers.values())
    const now = Date.now()

    const activePeers = peers.filter((p) => now - p.lastSeen < PEER_TIMEOUT)
    const connectedPeers = sgnProtocolEngine.getConnectedPeers().length

    const capabilities: Record<PeerCapability, number> = {
      relay: 0,
      storage: 0,
      search: 0,
      bridge: 0,
      validator: 0,
    }

    for (const peer of peers) {
      for (const cap of peer.capabilities) {
        capabilities[cap]++
      }
    }

    const avgLatency =
      activePeers.length > 0 ? activePeers.reduce((sum, p) => sum + p.latency, 0) / activePeers.length : 0

    const avgReputation = peers.length > 0 ? peers.reduce((sum, p) => sum + p.reputation, 0) / peers.length : 0

    return {
      totalPeers: peers.length,
      activePeers: activePeers.length,
      connectedPeers,
      capabilities,
      averageLatency: Math.round(avgLatency),
      averageReputation: Math.round(avgReputation),
    }
  }

  /**
   * Subscribe to peer discovered events
   */
  onDiscover(callback: (peer: DiscoveredPeer) => void): () => void {
    this.onPeerDiscovered.push(callback)
    return () => {
      const idx = this.onPeerDiscovered.indexOf(callback)
      if (idx > -1) this.onPeerDiscovered.splice(idx, 1)
    }
  }

  /**
   * Subscribe to peer lost events
   */
  onLost(callback: (peerId: string) => void): () => void {
    this.onPeerLost.push(callback)
    return () => {
      const idx = this.onPeerLost.indexOf(callback)
      if (idx > -1) this.onPeerLost.splice(idx, 1)
    }
  }

  async addBootstrapPeer(peerId: string, capabilities: PeerCapability[] = ["relay"]): Promise<void> {
    const peer: DiscoveredPeer = {
      id: peerId,
      publicKey: "",
      address: `peer://${peerId.substring(0, 16)}`,
      port: 0,
      reputation: 75,
      lastSeen: Date.now(),
      latency: 0,
      capabilities,
      zone: "bootstrap",
    }

    this.addPeer(peer)

    // Try to establish connection
    try {
      await sgnProtocolEngine.connectToPeer(peerId)
    } catch (error) {
      logger.log("WARN", "PeerDiscovery", "Failed to connect to bootstrap peer:", error)
    }
  }
}

// Singleton instance
export const peerDiscovery = new PeerDiscoveryEngine()
