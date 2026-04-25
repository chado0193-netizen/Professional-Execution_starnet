/**
 * Identity Entity Adapter
 * Adapts identity system to work with Substrate Entity model
 */

import { type Entity, EntityBuilder, type Capability } from "../entity"
import type { LiquidIdentityData } from "../../core"

const IDENTITY_BASE_TTL = 365 * 24 * 60 * 60 * 1000 // 1 year
const MAX_IDENTITY_RENEWALS = 100 // Can be renewed many times

export class IdentityEntityAdapter {
  /**
   * Convert Identity to Entity
   */
  static async toEntity(identity: LiquidIdentityData): Promise<Entity> {
    const builder = new EntityBuilder("identity")
      .withData({
        publicKey: identity.publicKey,
        encryptionPublicKey: identity.encryptionPublicKey,
        displayName: identity.displayName,
        avatar: identity.avatar,
        reputation: identity.reputation,
        flowBalance: identity.flowBalance,
      })
      .withTTL(IDENTITY_BASE_TTL)
      .withTemporalRules({
        renewalPolicy: "manual",
        decayThreshold: 0.9, // Start decay at 90% of lifetime
        decayFunction: "linear",
        canRenew: true,
        maxRenewals: MAX_IDENTITY_RENEWALS,
        renewalCost: 10, // 10 Flow to renew identity
      })
      .withTags("identity", "liquid")

    // Identity core capabilities
    const capabilities: Capability[] = [
      {
        id: "identity.sign",
        type: "identity.sign",
        grantedAt: Date.now(),
        expiresAt: null, // Never expires while identity active
        context: [],
        strength: 1.0,
        canDelegate: false,
        decayRate: 0,
      },
      {
        id: "identity.encrypt",
        type: "identity.encrypt",
        grantedAt: Date.now(),
        expiresAt: null,
        context: [],
        strength: 1.0,
        canDelegate: false,
        decayRate: 0,
      },
      {
        id: "message.send",
        type: "message.send",
        grantedAt: Date.now(),
        expiresAt: null,
        context: [],
        strength: Math.min(identity.reputation / 100, 1.0), // Strength based on reputation
        canDelegate: false,
        decayRate: 0.0001,
      },
      {
        id: "storage.write",
        type: "storage.write",
        grantedAt: Date.now(),
        expiresAt: null,
        context: [],
        strength: Math.min(identity.flowBalance / 100, 1.0), // Strength based on flow balance
        canDelegate: false,
        decayRate: 0.0001,
      },
    ]

    capabilities.forEach((cap) => builder.withCapability(cap))

    // Add sub-identity relationships
    if (identity.subIdentities && identity.subIdentities.length > 0) {
      identity.subIdentities.forEach((subId) => {
        builder.withRelationship({
          targetId: subId.id,
          type: "child",
          strength: 1.0,
          createdAt: subId.createdAt,
        })
      })
    }

    return builder.build(identity.id)
  }

  /**
   * Convert Entity back to Identity
   */
  static fromEntity(entity: Entity): LiquidIdentityData {
    const data = entity.data as any

    return {
      id: entity.id,
      publicKey: data.publicKey,
      encryptionPublicKey: data.encryptionPublicKey,
      displayName: data.displayName,
      avatar: data.avatar,
      reputation: data.reputation,
      flowBalance: data.flowBalance,
      createdAt: entity.lifecycle.createdAt,
      subIdentities: entity.metadata.relationships
        .filter((r) => r.type === "child")
        .map((r) => ({
          id: r.targetId,
          alias: "",
          context: "",
          createdAt: r.createdAt,
          linkedToMain: true,
        })),
      valueSignature: entity.signature,
    }
  }
}
