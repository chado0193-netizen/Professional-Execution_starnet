/**
 * Peer Entity Adapter
 * Adapts peer discovery to work with Substrate Entity model
 */

import { type Entity, EntityBuilder, type Capability } from "../entity"
import type { DiscoveredPeer, PeerCapability } from "../../protocol/peer-discovery"

const PEER_TTL = 60 * 60 * 1000 // 1 hour
const PEER_ANNOUNCEMENT_RENEWAL = 30 * 60 * 1000 // Re-announce every 30 min

export class PeerEntityAdapter {
  /**
   * Convert Peer to Entity
   */
  static async toEntity(peer: DiscoveredPeer): Promise<Entity> {
    const builder = new EntityBuilder("peer")
      .withData({
        publicKey: peer.publicKey,
        address: peer.address,
        port: peer.port,
        latency: peer.latency,
        zone: peer.zone,
      })
      .withTTL(PEER_TTL)
      .withTemporalRules({
        renewalPolicy: "automatic",
        decayThreshold: 0.5, // Start decay at 50% - peers can disappear quickly
        decayFunction: "exponential",
        canRenew: true,
        maxRenewals: 1000, // Peers can renew indefinitely while active
        renewalCost: 0, // Free to stay connected
      })
      .withTags("peer", peer.zone, ...peer.capabilities)

    // Map peer capabilities to entity capabilities
    const capabilities = this.mapPeerCapabilities(peer.capabilities, peer.reputation)
    capabilities.forEach((cap) => builder.withCapability(cap))

    return builder.build(peer.id)
  }

  /**
   * Convert Entity back to Peer
   */
  static fromEntity(entity: Entity): DiscoveredPeer {
    const data = entity.data as any

    // Extract capabilities from entity
    const capabilities: PeerCapability[] = []
    for (const [_, cap] of Array.from(entity.capabilities.capabilities)) {
      if (cap.type.startsWith("peer.")) {
        const peerCap = cap.type.replace("peer.", "") as PeerCapability
        capabilities.push(peerCap)
      }
    }

    return {
      id: entity.id,
      publicKey: data.publicKey,
      address: data.address,
      port: data.port,
      reputation: Math.floor(entity.metadata.valueScore),
      lastSeen: entity.lifecycle.createdAt,
      latency: data.latency,
      capabilities,
      zone: data.zone,
    }
  }

  private static mapPeerCapabilities(peerCaps: PeerCapability[], reputation: number): Capability[] {
    const now = Date.now()
    const capStrength = Math.min(reputation / 100, 1.0)

    return peerCaps.map((capType) => ({
      id: `peer.${capType}`,
      type: `peer.${capType}`,
      grantedAt: now,
      expiresAt: now + PEER_TTL,
      context: [],
      strength: capStrength,
      canDelegate: false,
      decayRate: 0.01, // Peer capabilities decay faster
    }))
  }
}
