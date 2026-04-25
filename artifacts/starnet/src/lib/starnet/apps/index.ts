/**
 * StarNet App Engine
 * Secure application execution in isolated sandbox environment.
 *
 * This is the canonical App Engine for StarNet. It owns:
 *   - The local app registry of built-in apps (`AppRegistry`)
 *   - The sandboxed execution environment (`SandboxEnvironment`)
 *   - The user's installed-apps catalogue (`AppEngine`)
 *
 * Persistence uses `distributedStorage` so installed-apps lists are
 * replicated across the user's devices (with a `localStorage` fallback
 * during early boot, before the distributed layer initializes).
 *
 * Apps may also be discovered and installed from the distributed DAG
 * via `appEngine.installFromDag(hash, opts)`, which downloads the
 * manifest from the network instead of looking it up in the local
 * registry.
 */

import { valueEngine } from "../search"
import { flowEconomy, cryptoEngine, logger } from "../core"
import { distributedStorage } from "../storage/distributed-storage"
import { distributedDAG } from "../storage/distributed-dag"

// ============================================
// APP TYPES & INTERFACES
// ============================================

export type AppPermission =
  | "storage"
  | "network"
  | "crypto"
  | "identity"
  | "flow"
  | "ui"
  | "notifications"
  | "camera"
  | "microphone"
  | "location"

export type AppStatus = "available" | "installed" | "running" | "suspended" | "error"

export interface AppManifest {
  id: string
  name: string
  version: string
  description: string
  author: {
    id: string
    name: string
    publicKey: string
  }
  permissions: AppPermission[]
  category: string
  tags: string[]
  icon?: string
  homepage?: string
  repository?: string
  signature: string
  createdAt: number
  updatedAt: number
}

export interface InstalledApp {
  manifest: AppManifest
  status: AppStatus
  installedAt: number
  lastUsed: number
  flowSpent: number
  dataUsage: number
  permissions: {
    granted: AppPermission[]
    denied: AppPermission[]
  }
}

export interface AppInstance {
  id: string
  appId: string
  startedAt: number
  state: Record<string, unknown>
  resources: {
    cpuUsage: number
    memoryUsage: number
    networkUsage: number
  }
}

export interface AppExecutionResult {
  success: boolean
  output?: unknown
  error?: string
  flowCost: number
  executionTime: number
}

// ============================================
// SANDBOX ENVIRONMENT
// ============================================

interface SandboxLimits {
  maxCpu: number // percentage (0-1)
  maxMemory: number // MB
  maxNetworkQuota: number // MB per day
  maxExecutionTime: number // ms
  maxStorageQuota: number // MB
}

class SandboxEnvironment {
  private limits: SandboxLimits = {
    maxCpu: 0.1, // 10% CPU
    maxMemory: 100, // 100MB
    maxNetworkQuota: 50, // 50MB/day
    maxExecutionTime: 30000, // 30 seconds
    maxStorageQuota: 50, // 50MB
  }

  private activeInstances: Map<string, AppInstance> = new Map()
  private resourceUsage: Map<string, { cpu: number; memory: number; network: number }> = new Map()

  async createInstance(app: InstalledApp, initialState: Record<string, unknown> = {}): Promise<AppInstance> {
    const instanceId = await cryptoEngine.generateIdentityId()

    const instance: AppInstance = {
      id: instanceId,
      appId: app.manifest.id,
      startedAt: Date.now(),
      state: initialState,
      resources: {
        cpuUsage: 0,
        memoryUsage: 0,
        networkUsage: 0,
      },
    }

    this.activeInstances.set(instanceId, instance)
    this.resourceUsage.set(instanceId, { cpu: 0, memory: 0, network: 0 })

    return instance
  }

  async executeInSandbox(
    instance: AppInstance,
    code: string,
    context: Record<string, unknown>,
  ): Promise<AppExecutionResult> {
    const startTime = Date.now()

    try {
      // Check resource limits before execution
      const usage = this.resourceUsage.get(instance.id)
      if (usage && usage.cpu > this.limits.maxCpu) {
        throw new Error("تم تجاوز حد استخدام المعالج")
      }

      // Create restricted execution context
      const sandboxContext = this.createRestrictedContext(context, instance)

      // Execute with timeout
      const result = await this.executeWithTimeout(code, sandboxContext, this.limits.maxExecutionTime)

      // Update resource usage
      const executionTime = Date.now() - startTime
      this.updateResourceUsage(instance.id, {
        cpu: executionTime / 1000 / 60, // Approximate CPU time
        memory: 0,
        network: 0,
      })

      // Calculate flow cost based on resources used
      const flowCost = this.calculateFlowCost(executionTime, 0)

      return {
        success: true,
        output: result,
        flowCost,
        executionTime,
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "خطأ غير معروف",
        flowCost: 0,
        executionTime: Date.now() - startTime,
      }
    }
  }

  private createRestrictedContext(
    context: Record<string, unknown>,
    instance: AppInstance,
  ): Record<string, unknown> {
    // Create a restricted API that the app can use
    return {
      ...context,
      // Safe APIs
      console: {
        log: (...args: unknown[]) => console.log(`[App:${instance.appId}]`, ...args),
        warn: (...args: unknown[]) => console.warn(`[App:${instance.appId}]`, ...args),
        error: (...args: unknown[]) => console.error(`[App:${instance.appId}]`, ...args),
      },
      // Storage API (sandboxed)
      storage: {
        get: (key: string) => this.getAppStorage(instance.appId, key),
        set: (key: string, value: unknown) => this.setAppStorage(instance.appId, key, value),
        delete: (key: string) => this.deleteAppStorage(instance.appId, key),
      },
      // Crypto API (safe subset)
      crypto: {
        hash: (data: string) => cryptoEngine.hash(data),
        randomId: () => cryptoEngine.generateIdentityId(),
      },
      // State management
      state: instance.state,
      setState: (newState: Record<string, unknown>) => {
        instance.state = { ...instance.state, ...newState }
      },
    }
  }

  private async executeWithTimeout(
    code: string,
    context: Record<string, unknown>,
    timeout: number,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("تم تجاوز وقت التنفيذ المسموح"))
      }, timeout)

      try {
        // In a real implementation, this would use WebAssembly or Web Workers
        // For now, we simulate safe execution
        const safeFunction = new Function(
          ...Object.keys(context),
          `
          "use strict";
          ${code}
        `,
        )

        const result = safeFunction(...Object.values(context))
        clearTimeout(timer)
        resolve(result)
      } catch (error) {
        clearTimeout(timer)
        reject(error)
      }
    })
  }

  private getAppStorage(appId: string, key: string): unknown {
    const storageKey = `starnet_app_${appId}_${key}`
    const value = localStorage.getItem(storageKey)
    return value ? JSON.parse(value) : null
  }

  private setAppStorage(appId: string, key: string, value: unknown): void {
    const storageKey = `starnet_app_${appId}_${key}`
    localStorage.setItem(storageKey, JSON.stringify(value))
  }

  private deleteAppStorage(appId: string, key: string): void {
    const storageKey = `starnet_app_${appId}_${key}`
    localStorage.removeItem(storageKey)
  }

  private updateResourceUsage(
    instanceId: string,
    delta: { cpu: number; memory: number; network: number },
  ): void {
    const current = this.resourceUsage.get(instanceId) || { cpu: 0, memory: 0, network: 0 }
    this.resourceUsage.set(instanceId, {
      cpu: current.cpu + delta.cpu,
      memory: current.memory + delta.memory,
      network: current.network + delta.network,
    })
  }

  private calculateFlowCost(executionTime: number, networkUsage: number): number {
    // Base cost + time-based cost + network cost
    const baseCost = 0.1
    const timeCost = (executionTime / 1000) * 0.01 // 0.01 Flow per second
    const networkCost = networkUsage * 0.001 // 0.001 Flow per KB

    return Math.ceil((baseCost + timeCost + networkCost) * 100) / 100
  }

  async terminateInstance(instanceId: string): Promise<void> {
    this.activeInstances.delete(instanceId)
    this.resourceUsage.delete(instanceId)
  }

  getActiveInstances(): AppInstance[] {
    return Array.from(this.activeInstances.values())
  }

  getInstanceResources(instanceId: string): AppInstance["resources"] | null {
    return this.activeInstances.get(instanceId)?.resources || null
  }
}

export const sandbox = new SandboxEnvironment()

// ============================================
// APP REGISTRY (DISTRIBUTED)
// ============================================

class AppRegistry {
  private apps: Map<string, AppManifest> = new Map()

  constructor() {
    // Initialize with default StarNet apps
    this.registerDefaultApps()
  }

  private registerDefaultApps(): void {
    const defaultApps: AppManifest[] = [
      {
        id: "secure-messaging",
        name: "مراسلة آمنة",
        version: "1.0.0",
        description: "تطبيق مراسلة مشفر من طرف إلى طرف مع دعم المجموعات",
        author: { id: "starnet-core", name: "StarNet Core Team", publicKey: "" },
        permissions: ["crypto", "storage", "network", "notifications"],
        category: "communication",
        tags: ["مراسلة", "تشفير", "خصوصية", "مجموعات"],
        signature: "",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: "encrypted-storage",
        name: "تخزين مشفر",
        version: "1.0.0",
        description: "تخزين ملفات موزع ومشفر على شبكة StarNet",
        author: { id: "starnet-core", name: "StarNet Core Team", publicKey: "" },
        permissions: ["crypto", "storage"],
        category: "storage",
        tags: ["تخزين", "ملفات", "تشفير", "سحابة"],
        signature: "",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: "flow-wallet",
        name: "محفظة التدفق",
        version: "1.0.0",
        description: "إدارة رصيد التدفق والتحويلات بين المستخدمين",
        author: { id: "starnet-core", name: "StarNet Core Team", publicKey: "" },
        permissions: ["crypto", "flow", "storage"],
        category: "finance",
        tags: ["محفظة", "تدفق", "تحويل", "مال"],
        signature: "",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: "governance-hub",
        name: "مركز الحوكمة",
        version: "1.0.0",
        description: "المشاركة في قرارات الشبكة والتصويت على المقترحات",
        author: { id: "starnet-core", name: "StarNet Core Team", publicKey: "" },
        permissions: ["identity", "flow", "network"],
        category: "governance",
        tags: ["حوكمة", "تصويت", "قرارات", "مجتمع"],
        signature: "",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: "decentralized-blog",
        name: "مدونة لامركزية",
        version: "1.0.0",
        description: "منصة تدوين بدون رقابة مركزية مع دعم التشفير",
        author: { id: "community", name: "مجتمع StarNet", publicKey: "" },
        permissions: ["storage", "network", "identity"],
        category: "content",
        tags: ["مدونة", "كتابة", "محتوى", "نشر"],
        signature: "",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: "identity-manager",
        name: "مدير الهويات",
        version: "1.0.0",
        description: "إدارة الهويات الفرعية والتحكم في الخصوصية",
        author: { id: "starnet-core", name: "StarNet Core Team", publicKey: "" },
        permissions: ["identity", "crypto", "storage"],
        category: "security",
        tags: ["هوية", "خصوصية", "أمان", "إدارة"],
        signature: "",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]

    for (const app of defaultApps) {
      this.apps.set(app.id, app)
    }
  }

  getApp(appId: string): AppManifest | null {
    return this.apps.get(appId) || null
  }

  getAllApps(): AppManifest[] {
    return Array.from(this.apps.values())
  }

  getAppsByCategory(category: string): AppManifest[] {
    return this.getAllApps().filter((app) => app.category === category)
  }

  searchApps(query: string): AppManifest[] {
    const lowerQuery = query.toLowerCase()
    return this.getAllApps().filter(
      (app) =>
        app.name.toLowerCase().includes(lowerQuery) ||
        app.description.toLowerCase().includes(lowerQuery) ||
        app.tags.some((tag) => tag.toLowerCase().includes(lowerQuery)),
    )
  }

  async registerApp(manifest: AppManifest): Promise<boolean> {
    // Verify app signature
    // In real implementation, would verify cryptographic signature

    // Check for SVP compliance
    const contentCheck = await valueEngine.analyzeContent(manifest.name + " " + manifest.description)
    if (!contentCheck.isValid) {
      throw new Error("التطبيق ينتهك بروتوكول القيم (SVP)")
    }

    this.apps.set(manifest.id, manifest)
    return true
  }
}

export const appRegistry = new AppRegistry()

// ============================================
// APP ENGINE
// ============================================

export const STORAGE_KEY = "starnet_installed_apps"
export const INSTALL_COST = 5 // Flow charged on install

export class AppEngine {
  private installedApps: Map<string, InstalledApp> = new Map()
  private runningInstances: Map<string, AppInstance> = new Map()
  private hydrated = false

  constructor() {
    // Synchronous bootstrap from localStorage (fast, available before
    // distributedStorage is ready). hydrate() then promotes to the
    // distributed layer asynchronously.
    this.bootstrapFromLocalStorage()
    void this.hydrate()
  }

  private bootstrapFromLocalStorage(): void {
    if (typeof window === "undefined") return
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY)
      if (!stored) return
      const apps = JSON.parse(stored) as InstalledApp[]
      for (const app of apps) {
        this.installedApps.set(app.manifest.id, app)
      }
    } catch (error) {
      logger.log("WARN", "AppEngine", "Failed to bootstrap installed apps from localStorage", undefined, error)
    }
  }

  private async hydrate(): Promise<void> {
    try {
      const stored = await distributedStorage.getItem(STORAGE_KEY)
      if (Array.isArray(stored)) {
        const apps = stored as InstalledApp[]
        this.installedApps.clear()
        for (const app of apps) {
          this.installedApps.set(app.manifest.id, app)
        }
      }
    } catch (error) {
      logger.log("WARN", "AppEngine", "Distributed hydrate of installed apps failed", undefined, error)
    } finally {
      this.hydrated = true
    }
  }

  private async persist(): Promise<void> {
    const apps = Array.from(this.installedApps.values())
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(apps))
      } catch (error) {
        logger.log("WARN", "AppEngine", "Failed to write installed apps to localStorage", undefined, error)
      }
    }
    try {
      await distributedStorage.setItem(STORAGE_KEY, apps, { replicate: true })
    } catch (error) {
      logger.log("WARN", "AppEngine", "Failed to write installed apps to distributed storage", undefined, error)
    }
  }

  /**
   * Install an app from the local registry.
   * Charges the user `INSTALL_COST` Flow.
   */
  async installApp(
    appId: string,
    grantedPermissions: AppPermission[],
    identityId: string,
  ): Promise<InstalledApp> {
    const manifest = appRegistry.getApp(appId)
    if (!manifest) {
      throw new Error(`التطبيق ${appId} غير موجود في السجل`)
    }
    return this.installManifest(manifest, grantedPermissions, identityId)
  }

  /**
   * Install an app from the distributed DAG. The manifest is fetched by
   * its content hash, validated, and run through the value engine before
   * it is added to the local catalogue and the registry.
   */
  async installFromDag(
    appHash: string,
    grantedPermissions: AppPermission[],
    identityId: string,
  ): Promise<InstalledApp> {
    const node = await distributedDAG.get(appHash)
    if (!node) {
      throw new Error("التطبيق غير موجود على الشبكة")
    }

    const data = (node as { data?: unknown }).data
    const manifest = data as AppManifest | undefined
    if (!manifest || !manifest.id || !manifest.name || !manifest.author) {
      throw new Error("بيانات التطبيق غير صالحة")
    }

    // Make the DAG-discovered app visible in the local registry as well
    await appRegistry.registerApp(manifest)

    return this.installManifest(manifest, grantedPermissions, identityId)
  }

  private async installManifest(
    manifest: AppManifest,
    grantedPermissions: AppPermission[],
    identityId: string,
  ): Promise<InstalledApp> {
    if (this.installedApps.has(manifest.id)) {
      throw new Error("التطبيق مثبت مسبقاً")
    }

    const requiredPermissions: AppPermission[] = ["storage", "crypto"]
    for (const required of requiredPermissions) {
      if (manifest.permissions.includes(required) && !grantedPermissions.includes(required)) {
        throw new Error(`صلاحية ${required} مطلوبة لتثبيت هذا التطبيق`)
      }
    }

    const balance = flowEconomy.getBalance(identityId)
    if (balance < INSTALL_COST) {
      throw new Error(`رصيد غير كافٍ. المطلوب: ${INSTALL_COST} تدفق`)
    }

    // Pass the explicit amount so we charge INSTALL_COST, not the
    // default `premium_features` price.
    await flowEconomy.consume(identityId, INSTALL_COST, "premium_features")

    const deniedPermissions = manifest.permissions.filter((p) => !grantedPermissions.includes(p))

    const installedApp: InstalledApp = {
      manifest,
      status: "installed",
      installedAt: Date.now(),
      lastUsed: Date.now(),
      flowSpent: INSTALL_COST,
      dataUsage: 0,
      permissions: {
        granted: grantedPermissions,
        denied: deniedPermissions,
      },
    }

    this.installedApps.set(manifest.id, installedApp)
    await this.persist()

    logger.log("INFO", "AppEngine", `Installed app ${manifest.id} (${manifest.name})`)
    return installedApp
  }

  async uninstallApp(appId: string): Promise<void> {
    if (this.runningInstances.has(appId)) {
      await this.stopApp(appId)
    }

    if (typeof window !== "undefined") {
      const prefix = `starnet_app_${appId}_`
      const keys: string[] = []
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i)
        if (k && k.startsWith(prefix)) keys.push(k)
      }
      for (const key of keys) window.localStorage.removeItem(key)
    }

    this.installedApps.delete(appId)
    await this.persist()
    logger.log("INFO", "AppEngine", `Uninstalled app ${appId}`)
  }

  async launchApp(appId: string): Promise<AppInstance> {
    const installedApp = this.installedApps.get(appId)
    if (!installedApp) {
      throw new Error("التطبيق غير مثبت")
    }
    if (installedApp.status === "suspended") {
      throw new Error("التطبيق معلق - أعد تفعيله قبل التشغيل")
    }

    const existing = this.runningInstances.get(appId)
    if (existing) return existing

    const instance = await sandbox.createInstance(installedApp)

    installedApp.status = "running"
    installedApp.lastUsed = Date.now()

    this.runningInstances.set(appId, instance)
    await this.persist()

    return instance
  }

  async stopApp(appId: string): Promise<void> {
    const instance = this.runningInstances.get(appId)
    if (instance) {
      await sandbox.terminateInstance(instance.id)
      this.runningInstances.delete(appId)
    }

    const installedApp = this.installedApps.get(appId)
    if (installedApp && installedApp.status === "running") {
      installedApp.status = "installed"
      await this.persist()
    }
  }

  async executeAppAction(
    appId: string,
    action: string,
    params: Record<string, unknown>,
  ): Promise<AppExecutionResult> {
    const instance = this.runningInstances.get(appId)
    if (!instance) {
      throw new Error("التطبيق غير قيد التشغيل")
    }

    const installedApp = this.installedApps.get(appId)
    if (!installedApp) {
      throw new Error("التطبيق غير مثبت")
    }

    const code = `
      return { action: ${JSON.stringify(action)}, params: ${JSON.stringify(params)}, executed: true };
    `

    const result = await sandbox.executeInSandbox(instance, code, params)

    if (result.success && result.flowCost > 0) {
      installedApp.flowSpent += result.flowCost
      await this.persist()
    }

    return result
  }

  /**
   * Suspend an installed app. Stops it if running and blocks future
   * launches until `reactivateApp` is called.
   */
  async suspendApp(appId: string, reason: string): Promise<boolean> {
    const installedApp = this.installedApps.get(appId)
    if (!installedApp) return false

    await this.stopApp(appId)
    installedApp.status = "suspended"
    await this.persist()
    logger.log("INFO", "AppEngine", `Suspended app ${appId} (${reason})`)
    return true
  }

  async reactivateApp(appId: string): Promise<boolean> {
    const installedApp = this.installedApps.get(appId)
    if (!installedApp || installedApp.status !== "suspended") return false
    installedApp.status = "installed"
    await this.persist()
    logger.log("INFO", "AppEngine", `Reactivated app ${appId}`)
    return true
  }

  /**
   * Replace the granted-permissions list for an installed app.
   * Returns the updated record, or `null` if the app is not installed.
   */
  async updatePermissions(
    appId: string,
    grantedPermissions: AppPermission[],
  ): Promise<InstalledApp | null> {
    const installedApp = this.installedApps.get(appId)
    if (!installedApp) return null
    const denied = installedApp.manifest.permissions.filter((p) => !grantedPermissions.includes(p))
    installedApp.permissions = { granted: grantedPermissions, denied }
    await this.persist()
    return installedApp
  }

  getInstalledApps(): InstalledApp[] {
    return Array.from(this.installedApps.values())
  }

  getInstalledApp(appId: string): InstalledApp | null {
    return this.installedApps.get(appId) || null
  }

  isInstalled(appId: string): boolean {
    return this.installedApps.has(appId)
  }

  isRunning(appId: string): boolean {
    return this.runningInstances.has(appId)
  }

  getRunningApps(): AppInstance[] {
    return Array.from(this.runningInstances.values())
  }

  isHydrated(): boolean {
    return this.hydrated
  }
}

export const appEngine = new AppEngine()
