/**
 * StarNet Core - Enhanced Architecture
 * Fixed and Reinforced Infrastructure Layer
 * 
 * This module provides:
 * - Cryptographic operations with full error handling
 * - Distributed storage with fallback mechanisms
 * - Liquid identity management with validation
 * - Flow economy with transaction integrity
 * - Complete logging and monitoring
 */

// ============================================
// TYPES & INTERFACES
// ============================================

export interface KeyPair {
  publicKey: CryptoKey
  privateKey: CryptoKey
  publicKeyRaw: ArrayBuffer
  privateKeyRaw: ArrayBuffer
}

export interface SealedData {
  iv: Uint8Array
  ciphertext: ArrayBuffer
}

export interface SignedMessage {
  message: string
  signature: ArrayBuffer
  publicKey: ArrayBuffer
}

export interface LiquidIdentityData {
  id: string
  publicKey: string
  encryptionPublicKey: string
  flowBalance: number
  reputation: number
  createdAt: number
  displayName?: string
  avatar?: string
  subIdentities: SubIdentity[]
  valueSignature: string
}

export interface SubIdentity {
  id: string
  alias: string
  context: string
  createdAt: number
  linkedToMain: boolean
}

export interface IdentityProof {
  identityId: string
  challenge: string
  signature: string
  timestamp: number
}

export interface FlowTransaction {
  id: string
  type: "grant" | "consume" | "transfer"
  amount: number
  reason: string
  fromId?: string
  toId: string
  timestamp: number
  hash: string
  previousHash: string
  signature?: string
}

export interface FlowBalance {
  identityId: string
  balance: number
  totalEarned: number
  totalSpent: number
  lastUpdated: number
}

// ============================================
// LOGGER - Comprehensive Logging System
// ============================================

type LogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR" | "CRITICAL"

interface LogEntry {
  timestamp: number
  level: LogLevel
  module: string
  message: string
  data?: unknown
  error?: unknown
}

class Logger {
  private logs: LogEntry[] = []
  private maxLogs = 1000
  private enableConsole =
    typeof process !== "undefined" && process.env?.NODE_ENV === "production"
      ? false
      : true

  setConsoleEnabled(enabled: boolean) {
    this.enableConsole = enabled
  }

  log(
    level: LogLevel,
    module: string,
    message: string,
    data?: unknown,
    error?: unknown,
  ) {
    const entry: LogEntry = {
      timestamp: Date.now(),
      level,
      module,
      message,
      data,
      error,
    }

    this.logs.push(entry)
    if (this.logs.length > this.maxLogs) {
      this.logs.shift()
    }

    if (this.enableConsole) {
      const prefix = `[${module}] ${message}`
      switch (level) {
        case "DEBUG":
          console.debug(prefix, data)
          break
        case "INFO":
          console.info(prefix, data)
          break
        case "WARN":
          console.warn(prefix, data)
          break
        case "ERROR":
          console.error(prefix, error || data)
          break
        case "CRITICAL":
          console.error(`🔴 CRITICAL: ${prefix}`, error || data)
          break
      }
    }
  }

  getLogs(level?: LogLevel): LogEntry[] {
    return level ? this.logs.filter((l) => l.level === level) : this.logs
  }

  clearLogs() {
    this.logs = []
  }
}

const logger = new Logger()

// ============================================
// ERROR HANDLING - Custom Error Classes
// ============================================

export class StarNetError extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message)
    this.name = "StarNetError"
  }
}

export class CryptoError extends StarNetError {
  constructor(message: string, details?: unknown) {
    super("CRYPTO_ERROR", message, details)
    this.name = "CryptoError"
  }
}

export class StorageError extends StarNetError {
  constructor(message: string, details?: unknown) {
    super("STORAGE_ERROR", message, details)
    this.name = "StorageError"
  }
}

export class IdentityError extends StarNetError {
  constructor(message: string, details?: unknown) {
    super("IDENTITY_ERROR", message, details)
    this.name = "IdentityError"
  }
}

export class FlowError extends StarNetError {
  constructor(message: string, details?: unknown) {
    super("FLOW_ERROR", message, details)
    this.name = "FlowError"
  }
}

// ============================================
// DISTRIBUTED STORAGE - Enhanced
// ============================================

interface StorageItem {
  key: string
  value: unknown
  timestamp: number
  encrypted: boolean
}

class DistributedStorage {
  private storage: Map<string, StorageItem> = new Map()
  private memoryBackup: Map<string, unknown> = new Map()

  async setItem(key: string, value: unknown, options?: { replicate?: boolean }): Promise<void> {
    try {
      const item: StorageItem = {
        key,
        value,
        timestamp: Date.now(),
        encrypted: false,
      }

      // Try localStorage first
      if (typeof window !== "undefined" && window.localStorage) {
        try {
          window.localStorage.setItem(`starnet_${key}`, JSON.stringify(item))
          logger.log("DEBUG", "DistributedStorage", `Saved to localStorage: ${key}`)
        } catch (e) {
          logger.log("WARN", "DistributedStorage", `localStorage failed, using memory: ${key}`, e)
          this.memoryBackup.set(key, value)
        }
      } else {
        this.memoryBackup.set(key, value)
      }

      // Keep in-memory copy
      this.storage.set(key, item)
    } catch (error) {
      logger.log("ERROR", "DistributedStorage", `Failed to set item: ${key}`, error)
      throw new StorageError(`Failed to save ${key}`, error)
    }
  }

  async getItem(key: string): Promise<unknown> {
    try {
      // Try localStorage first
      if (typeof window !== "undefined" && window.localStorage) {
        try {
          const stored = window.localStorage.getItem(`starnet_${key}`)
          if (stored) {
            const item = JSON.parse(stored) as StorageItem
            logger.log("DEBUG", "DistributedStorage", `Retrieved from localStorage: ${key}`)
            return item.value
          }
        } catch (e) {
          logger.log("WARN", "DistributedStorage", `localStorage read failed: ${key}`, e)
        }
      }

      // Fallback to memory
      const memValue = this.memoryBackup.get(key)
      if (memValue) {
        logger.log("DEBUG", "DistributedStorage", `Retrieved from memory: ${key}`)
        return memValue
      }

      // Check in-memory storage
      const item = this.storage.get(key)
      if (item) {
        logger.log("DEBUG", "DistributedStorage", `Retrieved from in-memory: ${key}`)
        return item.value
      }

      logger.log("WARN", "DistributedStorage", `Item not found: ${key}`)
      return null
    } catch (error) {
      logger.log("ERROR", "DistributedStorage", `Failed to get item: ${key}`, error)
      throw new StorageError(`Failed to retrieve ${key}`, error)
    }
  }

  async removeItem(key: string): Promise<void> {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem(`starnet_${key}`)
      }
      this.storage.delete(key)
      this.memoryBackup.delete(key)
      logger.log("DEBUG", "DistributedStorage", `Removed item: ${key}`)
    } catch (error) {
      logger.log("ERROR", "DistributedStorage", `Failed to remove item: ${key}`, error)
      throw new StorageError(`Failed to remove ${key}`, error)
    }
  }

  async clear(): Promise<void> {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const keys = Object.keys(window.localStorage)
        keys.forEach((key) => {
          if (key.startsWith("starnet_")) {
            window.localStorage.removeItem(key)
          }
        })
      }
      this.storage.clear()
      this.memoryBackup.clear()
      logger.log("INFO", "DistributedStorage", "Storage cleared")
    } catch (error) {
      logger.log("ERROR", "DistributedStorage", "Failed to clear storage", error)
      throw new StorageError("Failed to clear storage", error)
    }
  }
}

export const distributedStorage = new DistributedStorage()

// ============================================
// CRYPTO ENGINE - Enhanced
// ============================================

const isBrowser = typeof window !== "undefined"

class CryptoEngine {
  private getCrypto() {
    if (!isBrowser || typeof window.crypto === "undefined") {
      throw new CryptoError("Crypto operations are only available in browser")
    }
    return window.crypto
  }

  async generateSigningKeyPair(): Promise<KeyPair> {
    try {
      const crypto = this.getCrypto()
      const keyPair = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      )

      const publicKeyRaw = await crypto.subtle.exportKey("spki", keyPair.publicKey)
      const privateKeyRaw = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey)

      logger.log("DEBUG", "CryptoEngine", "Generated signing key pair")

      return {
        publicKey: keyPair.publicKey,
        privateKey: keyPair.privateKey,
        publicKeyRaw,
        privateKeyRaw,
      }
    } catch (error) {
      logger.log("ERROR", "CryptoEngine", "Failed to generate signing key pair", error)
      throw new CryptoError("Failed to generate signing key pair", error)
    }
  }

  async generateEncryptionKeyPair(): Promise<KeyPair> {
    try {
      const crypto = this.getCrypto()
      const keyPair = await crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveKey", "deriveBits"],
      )

      const publicKeyRaw = await crypto.subtle.exportKey("spki", keyPair.publicKey)
      const privateKeyRaw = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey)

      logger.log("DEBUG", "CryptoEngine", "Generated encryption key pair")

      return {
        publicKey: keyPair.publicKey,
        privateKey: keyPair.privateKey,
        publicKeyRaw,
        privateKeyRaw,
      }
    } catch (error) {
      logger.log("ERROR", "CryptoEngine", "Failed to generate encryption key pair", error)
      throw new CryptoError("Failed to generate encryption key pair", error)
    }
  }

  async generateIdentityId(): Promise<string> {
    try {
      const crypto = this.getCrypto()
      const randomBytes = crypto.getRandomValues(new Uint8Array(32))
      const hashBuffer = await crypto.subtle.digest("SHA-256", randomBytes)
      const id = this.arrayBufferToHex(hashBuffer)
      logger.log("DEBUG", "CryptoEngine", "Generated identity ID")
      return id
    } catch (error) {
      logger.log("ERROR", "CryptoEngine", "Failed to generate identity ID", error)
      throw new CryptoError("Failed to generate identity ID", error)
    }
  }

  async hash(data: string): Promise<string> {
    try {
      const crypto = this.getCrypto()
      const encoder = new TextEncoder()
      const hashBuffer = await crypto.subtle.digest("SHA-256", encoder.encode(data))
      return this.arrayBufferToHex(hashBuffer)
    } catch (error) {
      logger.log("ERROR", "CryptoEngine", "Failed to hash data", error)
      throw new CryptoError("Failed to hash data", error)
    }
  }

  async sign(message: string, privateKey: CryptoKey): Promise<ArrayBuffer> {
    try {
      const crypto = this.getCrypto()
      const encoder = new TextEncoder()
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        privateKey,
        encoder.encode(message),
      )
      logger.log("DEBUG", "CryptoEngine", "Signed message")
      return signature
    } catch (error) {
      logger.log("ERROR", "CryptoEngine", "Failed to sign message", error)
      throw new CryptoError("Failed to sign message", error)
    }
  }

  async sealPrivateKey(
    privateKeyRaw: ArrayBuffer,
    password: string,
  ): Promise<{ iv: Uint8Array; ciphertext: ArrayBuffer }> {
    try {
      const crypto = this.getCrypto()
      const encoder = new TextEncoder()
      const passwordKey = await crypto.subtle.importKey(
        "raw",
        encoder.encode(password),
        "PBKDF2",
        false,
        ["deriveKey"],
      )

      const salt = crypto.getRandomValues(new Uint8Array(16))
      const derivedKey = await crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
        passwordKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      )

      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, derivedKey, privateKeyRaw)

      const combined = new Uint8Array(salt.length + iv.length)
      combined.set(salt, 0)
      combined.set(iv, salt.length)

      logger.log("DEBUG", "CryptoEngine", "Sealed private key")

      return { iv: combined, ciphertext }
    } catch (error) {
      logger.log("ERROR", "CryptoEngine", "Failed to seal private key", error)
      throw new CryptoError("Failed to seal private key", error)
    }
  }

  arrayBufferToHex(buffer: ArrayBuffer): string {
    return Array.from(new Uint8Array(buffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  }

  arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer)
    let binary = ""
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i])
    }
    return btoa(binary)
  }
}

export const cryptoEngine = new CryptoEngine()

// ============================================
// LIQUID IDENTITY - Enhanced
// ============================================

class LiquidIdentity {
  private data: LiquidIdentityData | null = null
  private signingKeyPair: KeyPair | null = null
  private encryptionKeyPair: KeyPair | null = null

  async generate(): Promise<LiquidIdentityData> {
    try {
      logger.log("INFO", "LiquidIdentity", "Starting identity generation")

      const id = await cryptoEngine.generateIdentityId()
      logger.log("DEBUG", "LiquidIdentity", `Generated ID: ${id}`)

      this.signingKeyPair = await cryptoEngine.generateSigningKeyPair()
      logger.log("DEBUG", "LiquidIdentity", "Generated signing key pair")

      this.encryptionKeyPair = await cryptoEngine.generateEncryptionKeyPair()
      logger.log("DEBUG", "LiquidIdentity", "Generated encryption key pair")

      const valueStatement = `I accept the StarNet Value Protocol. ID: ${id}. Time: ${Date.now()}`
      const valueSignatureBuffer = await cryptoEngine.sign(valueStatement, this.signingKeyPair.privateKey)
      const valueSignature = cryptoEngine.arrayBufferToBase64(valueSignatureBuffer)
      logger.log("DEBUG", "LiquidIdentity", "Created value signature")

      this.data = {
        id,
        publicKey: cryptoEngine.arrayBufferToBase64(this.signingKeyPair.publicKeyRaw),
        encryptionPublicKey: cryptoEngine.arrayBufferToBase64(this.encryptionKeyPair.publicKeyRaw),
        flowBalance: 100,
        reputation: 50.0,
        createdAt: Date.now(),
        subIdentities: [],
        valueSignature,
      }

      logger.log("INFO", "LiquidIdentity", `Identity generated successfully: ${id}`)
      return this.data
    } catch (error) {
      logger.log("ERROR", "LiquidIdentity", "Failed to generate identity", error)
      throw new IdentityError("Failed to generate identity", error)
    }
  }

  async save(password: string): Promise<void> {
    try {
      if (!this.data || !this.signingKeyPair || !this.encryptionKeyPair) {
        throw new IdentityError("No identity to save - identity not generated yet")
      }

      logger.log("INFO", "LiquidIdentity", "Starting identity save")

      const sealedSigningKey = await cryptoEngine.sealPrivateKey(this.signingKeyPair.privateKeyRaw, password)
      const sealedEncryptionKey = await cryptoEngine.sealPrivateKey(this.encryptionKeyPair.privateKeyRaw, password)

      logger.log("DEBUG", "LiquidIdentity", "Sealed private keys")

      const storageData = {
        data: this.data,
        sealedSigningKey: {
          iv: cryptoEngine.arrayBufferToBase64(sealedSigningKey.iv.buffer as ArrayBuffer),
          ciphertext: cryptoEngine.arrayBufferToBase64(sealedSigningKey.ciphertext),
        },
        sealedEncryptionKey: {
          iv: cryptoEngine.arrayBufferToBase64(sealedEncryptionKey.iv.buffer as ArrayBuffer),
          ciphertext: cryptoEngine.arrayBufferToBase64(sealedEncryptionKey.ciphertext),
        },
      }

      await distributedStorage.setItem("starnet_liquid_identity", storageData, { replicate: true })
      logger.log("INFO", "LiquidIdentity", `Identity saved successfully: ${this.data.id}`)
    } catch (error) {
      logger.log("ERROR", "LiquidIdentity", "Failed to save identity", error)
      throw new IdentityError("Failed to save identity", error)
    }
  }

  async load(): Promise<LiquidIdentityData> {
    try {
      if (!isBrowser) {
        throw new IdentityError("Cannot load identity outside browser")
      }

      logger.log("INFO", "LiquidIdentity", "Starting identity load")

      const stored = await distributedStorage.getItem("starnet_liquid_identity")
      if (!stored) {
        throw new IdentityError("No identity found in storage")
      }

      const storageData = stored as any
      if (!storageData || !storageData.data || !storageData.data.id) {
        throw new IdentityError("Invalid identity data structure")
      }

      const loaded = storageData.data as LiquidIdentityData
      this.data = loaded
      logger.log("INFO", "LiquidIdentity", `Identity loaded successfully: ${loaded.id}`)
      return loaded
    } catch (error) {
      logger.log("ERROR", "LiquidIdentity", "Failed to load identity", error)
      await distributedStorage.removeItem("starnet_liquid_identity")
      throw new IdentityError("Failed to load identity", error)
    }
  }

  async exists(): Promise<boolean> {
    try {
      if (!isBrowser) return false
      const stored = await distributedStorage.getItem("starnet_liquid_identity")
      if (!stored) return false
      const parsed = stored as any
      const exists = !!(parsed && parsed.data && typeof parsed.data.id === "string" && parsed.data.id.length > 0)
      logger.log("DEBUG", "LiquidIdentity", `Identity exists: ${exists}`)
      return exists
    } catch (error) {
      logger.log("WARN", "LiquidIdentity", "Error checking identity existence", error)
      return false
    }
  }

  getData(): LiquidIdentityData | null {
    return this.data
  }

  static formatId(id: string): string {
    return `${id.substring(0, 8)}...${id.substring(id.length - 8)}`
  }

  static calculateLevel(reputation: number): number {
    return Math.floor(reputation / 10) + 1
  }

  static getReputationTitle(reputation: number): string {
    if (reputation >= 90) return "حارس النجوم"
    if (reputation >= 75) return "مستكشف المجرات"
    if (reputation >= 60) return "رائد الفضاء"
    if (reputation >= 45) return "مسافر النجوم"
    if (reputation >= 30) return "مبتدئ كوني"
    return "مواطن جديد"
  }
}

export const liquidIdentity = new LiquidIdentity()

// ============================================
// FLOW ECONOMY - Enhanced
// ============================================

export type GrantReason =
  | "new_identity"
  | "helpful_action"
  | "value_alignment"
  | "security_report"
  | "network_contribution"
  | "governance_participation"
  | "site_visit_reward"
  | "site_publish_bonus"

export type ServiceType =
  | "message_priority"
  | "storage_increase"
  | "compute_resources"
  | "governance_vote"
  | "premium_features"

export class FlowEconomy {
  private static instance: FlowEconomy
  private ledger: Map<string, FlowBalance> = new Map()
  private transactions: FlowTransaction[] = []
  private genesisHash: string = "0".repeat(64)

  private grantAmounts: Record<GrantReason, number> = {
    new_identity: 100,
    helpful_action: 10,
    value_alignment: 25,
    security_report: 50,
    network_contribution: 30,
    governance_participation: 5,
    site_visit_reward: 0.01,
    site_publish_bonus: 5,
  }

  private serviceCosts: Record<ServiceType, number> = {
    message_priority: 5,
    storage_increase: 20,
    compute_resources: 50,
    governance_vote: 1,
    premium_features: 30,
  }

  constructor() {
    logger.log("INFO", "FlowEconomy", "Initialized")
  }

  async grant(identityId: string, reason: GrantReason): Promise<FlowTransaction> {
    try {
      if (!identityId || !reason) {
        throw new FlowError("Invalid grant parameters")
      }

      const amount = this.grantAmounts[reason] || 0
      if (amount <= 0) {
        throw new FlowError(`Invalid grant reason: ${reason}`)
      }

      const transaction: FlowTransaction = {
        id: await cryptoEngine.generateIdentityId(),
        type: "grant",
        amount,
        reason,
        toId: identityId,
        timestamp: Date.now(),
        hash: "",
        previousHash: this.genesisHash,
      }

      transaction.hash = await this.hashTransaction(transaction)
      this.transactions.push(transaction)

      const balance = this.ledger.get(identityId) || {
        identityId,
        balance: 0,
        totalEarned: 0,
        totalSpent: 0,
        lastUpdated: Date.now(),
      }

      balance.balance += amount
      balance.totalEarned += amount
      balance.lastUpdated = Date.now()
      this.ledger.set(identityId, balance)

      logger.log("INFO", "FlowEconomy", `Granted ${amount} flow to ${identityId} for ${reason}`)
      return transaction
    } catch (error) {
      logger.log("ERROR", "FlowEconomy", "Failed to grant flow", error)
      throw new FlowError("Failed to grant flow", error)
    }
  }

  async consume(identityId: string, serviceOrAmount: ServiceType | number, maybeService?: ServiceType): Promise<FlowTransaction> {
    try {
      let amount: number
      let service: ServiceType
      if (typeof serviceOrAmount === "number") {
        amount = serviceOrAmount
        service = maybeService ?? "premium_features"
      } else {
        service = serviceOrAmount
        amount = this.serviceCosts[service] ?? 0
      }

      if (!identityId || amount <= 0) {
        throw new FlowError("Invalid consume parameters")
      }

      const balance = this.ledger.get(identityId)
      if (!balance || balance.balance < amount) {
        throw new FlowError(`Insufficient flow balance for ${service}`)
      }

      const transaction: FlowTransaction = {
        id: await cryptoEngine.generateIdentityId(),
        type: "consume",
        amount,
        reason: service,
        fromId: identityId,
        toId: identityId,
        timestamp: Date.now(),
        hash: "",
        previousHash: this.genesisHash,
      }

      transaction.hash = await this.hashTransaction(transaction)
      this.transactions.push(transaction)

      balance.balance -= amount
      balance.totalSpent += amount
      balance.lastUpdated = Date.now()
      this.ledger.set(identityId, balance)

      logger.log("INFO", "FlowEconomy", `Consumed ${amount} flow from ${identityId} for ${service}`)
      return transaction
    } catch (error) {
      logger.log("ERROR", "FlowEconomy", "Failed to consume flow", error)
      throw new FlowError("Failed to consume flow", error)
    }
  }

  async transfer(fromId: string, toId: string, amount: number, reason: string): Promise<FlowTransaction> {
    try {
      if (!fromId || !toId || amount <= 0 || !reason) {
        throw new FlowError("Invalid transfer parameters")
      }
      if (fromId === toId) {
        throw new FlowError("Cannot transfer to self")
      }
      const fromBalance = this.ledger.get(fromId)
      if (!fromBalance || fromBalance.balance < amount) {
        throw new FlowError(`Insufficient flow balance for transfer (need ${amount})`)
      }
      const toBalance = this.ledger.get(toId) || {
        identityId: toId,
        balance: 0,
        totalEarned: 0,
        totalSpent: 0,
        lastUpdated: Date.now(),
      }
      const transaction: FlowTransaction = {
        id: await cryptoEngine.generateIdentityId(),
        type: "transfer",
        amount,
        reason,
        fromId,
        toId,
        timestamp: Date.now(),
        hash: "",
        previousHash: this.genesisHash,
      }
      transaction.hash = await this.hashTransaction(transaction)
      this.transactions.push(transaction)

      fromBalance.balance -= amount
      fromBalance.totalSpent += amount
      fromBalance.lastUpdated = Date.now()
      this.ledger.set(fromId, fromBalance)

      toBalance.balance += amount
      toBalance.totalEarned += amount
      toBalance.lastUpdated = Date.now()
      this.ledger.set(toId, toBalance)

      logger.log("INFO", "FlowEconomy", `Transferred ${amount} flow ${fromId}→${toId} for ${reason}`)
      return transaction
    } catch (error) {
      logger.log("ERROR", "FlowEconomy", "Failed to transfer flow", error)
      throw new FlowError("Failed to transfer flow", error)
    }
  }

  getBalance(identityId: string): number {
    const info = this.ledger.get(identityId)
    return info ? info.balance : 0
  }

  getBalanceInfo(identityId: string): FlowBalance | null {
    return this.ledger.get(identityId) || null
  }

  getTransactions(identityId: string, limit: number = 10): FlowTransaction[] {
    return this.transactions
      .filter((tx) => tx.toId === identityId || tx.fromId === identityId)
      .slice(-limit)
  }

  private async hashTransaction(transaction: Partial<FlowTransaction>): Promise<string> {
    const data = JSON.stringify(transaction)
    return await cryptoEngine.hash(data)
  }
}

export const flowEconomy = new FlowEconomy()

// ============================================
// INITIALIZATION
// ============================================

export async function initializeStarNet(identityId: string): Promise<void> {
  try {
    logger.log("INFO", "StarNet", "Initializing StarNet core")

    // Grant initial flow for new identity
    await flowEconomy.grant(identityId, "new_identity")
    logger.log("INFO", "StarNet", "Initial flow granted")

    logger.log("INFO", "StarNet", "StarNet core initialized successfully")
  } catch (error) {
    logger.log("CRITICAL", "StarNet", "Failed to initialize StarNet", error)
    throw new StarNetError("INIT_FAILED", "Failed to initialize StarNet", error)
  }
}

// ============================================
// EXPORTS
// ============================================

export { Logger, logger }
