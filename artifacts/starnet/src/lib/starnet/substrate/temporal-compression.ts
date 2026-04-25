import { logger } from "../core"
/**
 * StarNet Substrate - Temporal Decay with State Compression
 *
 * As entities age and decay, their state is compressed.
 * Old data becomes increasingly summarized, reducing storage while preserving history.
 */

import type { Entity } from "./entity"
import { EntitySerializer } from "./serialization"

// ═══════════════════════════════════════════════════════════════
// COMPRESSION LEVELS
// ═══════════════════════════════════════════════════════════════

export enum CompressionLevel {
  NONE = 0, // Full data, no compression
  LOW = 1, // Minor compression, 90% fidelity
  MEDIUM = 2, // Moderate compression, 70% fidelity
  HIGH = 3, // Heavy compression, 50% fidelity
  ARCHIVE = 4, // Minimal data, 20% fidelity
}

export interface CompressedEntity {
  id: string
  type: string
  compressionLevel: CompressionLevel
  compressedAt: number
  originalSize: number
  compressedSize: number
  data: any
  metadata: {
    tags: string[]
    relationshipCount: number
    capabilityCount: number
  }
}

// ═══════════════════════════════════════════════════════════════
// COMPRESSION ENGINE
// ═══════════════════════════════════════════════════════════════

export class TemporalCompressionEngine {
  /**
   * Determine compression level based on entity age
   */
  determineCompressionLevel(entity: Entity): CompressionLevel {
    const age = Date.now() - entity.lifecycle.createdAt
    const lifePercentage = age / entity.temporal.ttl

    if (lifePercentage < 0.5) return CompressionLevel.NONE
    if (lifePercentage < 0.7) return CompressionLevel.LOW
    if (lifePercentage < 0.85) return CompressionLevel.MEDIUM
    if (lifePercentage < 0.95) return CompressionLevel.HIGH
    return CompressionLevel.ARCHIVE
  }

  /**
   * Compress entity based on compression level
   */
  async compress(entity: Entity, level?: CompressionLevel): Promise<CompressedEntity> {
    const compressionLevel = level || this.determineCompressionLevel(entity)
    const originalSize = EntitySerializer.getSize(entity)

    let compressedData: any

    switch (compressionLevel) {
      case CompressionLevel.NONE:
        compressedData = entity.data
        break

      case CompressionLevel.LOW:
        compressedData = this.compressLow(entity.data)
        break

      case CompressionLevel.MEDIUM:
        compressedData = this.compressMedium(entity.data)
        break

      case CompressionLevel.HIGH:
        compressedData = this.compressHigh(entity.data)
        break

      case CompressionLevel.ARCHIVE:
        compressedData = this.compressArchive(entity.data)
        break
    }

    const compressed: CompressedEntity = {
      id: entity.id,
      type: entity.type,
      compressionLevel,
      compressedAt: Date.now(),
      originalSize,
      compressedSize: JSON.stringify(compressedData).length,
      data: compressedData,
      metadata: {
        tags: entity.metadata.tags,
        relationshipCount: entity.metadata.relationships.length,
        capabilityCount: entity.capabilities.capabilities.size,
      },
    }

    logger.log("INFO", "TemporalCompression", "Compressed entity:", [entity.id.substring(0, 16), "Level:", CompressionLevel[compressionLevel], "Savings:", ((1 - compressed.compressedSize / originalSize) * 100).toFixed(1) + "%"])

    return compressed
  }

  /**
   * Low compression: Remove verbose fields
   */
  private compressLow(data: any): any {
    if (typeof data !== "object" || data === null) return data

    const compressed: any = {}

    for (const [key, value] of Object.entries(data)) {
      // Skip metadata fields
      if (key === "metadata" || key === "debug" || key === "verbose") continue

      // Compress nested objects
      if (typeof value === "object" && value !== null) {
        compressed[key] = this.compressLow(value)
      } else {
        compressed[key] = value
      }
    }

    return compressed
  }

  /**
   * Medium compression: Summarize arrays and long strings
   */
  private compressMedium(data: any): any {
    if (typeof data !== "object" || data === null) {
      if (typeof data === "string" && data.length > 100) {
        return data.substring(0, 100) + "..."
      }
      return data
    }

    if (Array.isArray(data)) {
      // Keep first and last items, summarize middle
      if (data.length > 5) {
        return [data[0], `... ${data.length - 2} items ...`, data[data.length - 1]]
      }
      return data.map((item) => this.compressMedium(item))
    }

    const compressed: any = {}

    for (const [key, value] of Object.entries(data)) {
      if (key === "metadata" || key === "history" || key === "logs") continue

      if (Array.isArray(value) && value.length > 5) {
        compressed[key] = [value[0], `... ${value.length - 2} items ...`, value[value.length - 1]]
      } else if (typeof value === "string" && value.length > 100) {
        compressed[key] = value.substring(0, 100) + "..."
      } else if (typeof value === "object") {
        compressed[key] = this.compressMedium(value)
      } else {
        compressed[key] = value
      }
    }

    return compressed
  }

  /**
   * High compression: Keep only essential fields
   */
  private compressHigh(data: any): any {
    if (typeof data !== "object" || data === null) {
      return typeof data === "string" && data.length > 50 ? data.substring(0, 50) + "..." : data
    }

    const essential: any = {}

    // Only keep fields that are likely essential
    const essentialKeys = ["id", "type", "name", "title", "status", "value"]

    for (const key of essentialKeys) {
      if (key in data) {
        essential[key] = data[key]
      }
    }

    return essential
  }

  /**
   * Archive compression: Minimal summary only
   */
  private compressArchive(data: any): any {
    return {
      summary: "Archived entity data",
      type: typeof data,
      keys: typeof data === "object" && data !== null ? Object.keys(data).length : 0,
    }
  }

  /**
   * Calculate compression savings
   */
  calculateSavings(original: number, compressed: number): number {
    return (1 - compressed / original) * 100
  }
}

export const temporalCompression = new TemporalCompressionEngine()
