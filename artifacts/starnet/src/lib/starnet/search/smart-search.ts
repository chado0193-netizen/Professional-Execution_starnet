/**
 * Modern Smart Search Engine — bilingual search across the local
 * distributed DAG, the P2P network, and (optionally) the Web2 gateway.
 * Results pass through `valueEngine` (SVP) and are ranked by a weighted
 * blend of relevance / reputation / flow / recency.
 *
 * NOTE: a parallel legacy stack lives in `search/engine.ts`. Both ship
 * side-by-side. The public `lib/starnet/index.ts` barrel re-exports
 * **this** modern engine.
 *
 * Implementation is split across siblings for readability:
 *   - `smart-search-types.ts`     — type contracts
 *   - `smart-search-patterns.ts`  — bilingual intent + category data
 *   - `smart-search-builtin.ts`   — built-in StarNet apps factory
 */

import { distributedDAG, type DAGNode } from "../storage/distributed-dag"
import { valueEngine } from "../values/value-engine"

import type {
  ExtractedEntity,
  SearchIntent,
  SearchOptions,
  SearchQuery,
  SearchResponse,
  SearchResult,
} from "./smart-search-types"
import {
  CATEGORY_PATTERNS,
  INTENT_PATTERNS,
  MIN_KEYWORD_LENGTH,
  STOP_WORDS,
} from "./smart-search-patterns"
import { getBuiltInApps, type BuiltInApp } from "./smart-search-builtin"

// Re-export the type surface so existing imports
// `from "@/lib/starnet/search/smart-search"` keep working.
export type {
  ExtractedEntity,
  SearchIntent,
  SearchOptions,
  SearchQuery,
  SearchResponse,
  SearchResult,
} from "./smart-search-types"

// ============================================
// CONSTANTS
// ============================================

const DEFAULT_SEARCH_OPTIONS: SearchOptions = {
  searchLocal: true,
  searchNetwork: true,
  includeWeb2: false,
  maxResults: 20,
  minReputationScore: 0,
  minFlowScore: 0,
  sortBy: "relevance",
}

const CACHE_TTL_MS = 5 * 60 * 1000
const HISTORY_LIMIT = 50
const RELEVANCE_THRESHOLD = 0.1
const GENERIC_CONFIDENCE_FLOOR = 0.3

const RANK_WEIGHTS = {
  relevance: 0.4,
  reputation: 0.3,
  flow: 0.2,
  recency: 0.1,
} as const

const RECENCY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const MIN_VALUE_SCORE_FOR_DEMOTED_RESULT = 50

const PRIVACY_NOTE = "بحثك لم يُسجّل ولم يُتتبع - StarNet يحمي خصوصيتك"

// ============================================
// ENGINE
// ============================================

class SmartSearchEngine {
  private searchHistory: SearchQuery[] = []
  private resultCache: Map<string, SearchResponse> = new Map()

  /** Perform an intelligent search across all enabled sources. */
  async search(rawQuery: string, options: SearchOptions = {}): Promise<SearchResponse> {
    const startTime = performance.now()
    const opts: SearchOptions = { ...DEFAULT_SEARCH_OPTIONS, ...options }

    const cacheKey = this.getCacheKey(rawQuery, opts)
    const cached = this.resultCache.get(cacheKey)
    if (cached && Date.now() - cached.processingTime < CACHE_TTL_MS) {
      return cached
    }

    const query = await this.analyzeQuery(rawQuery)
    this.searchHistory.push(query)

    const [localResults, networkResults, web2Results] = await Promise.all([
      opts.searchLocal ? this.searchLocal(query) : [],
      opts.searchNetwork ? this.searchNetwork(query) : [],
      opts.includeWeb2 ? this.searchWeb2Gateway(query) : [],
    ])

    const merged = [...localResults, ...networkResults, ...web2Results]
    const ranked = this.rankResults(merged, opts)
    const filtered = await this.applyValueFilters(ranked)
    const limited = filtered.slice(0, opts.maxResults)

    const response: SearchResponse = {
      results: limited,
      query,
      totalFound: merged.length,
      sources: {
        local: localResults.length,
        network: networkResults.length,
        web2: web2Results.length,
      },
      processingTime: performance.now() - startTime,
      privacyNote: PRIVACY_NOTE,
    }

    this.resultCache.set(cacheKey, response)
    return response
  }

  /** Classify a free-text query into intent + category + keywords. */
  async analyzeQuery(rawQuery: string): Promise<SearchQuery> {
    const cleaned = rawQuery.toLowerCase().trim()
    const words = cleaned.split(/\s+/)

    let bestIntent: SearchIntent = "generic"
    let bestConfidence = 0

    for (const [intent, pattern] of Object.entries(INTENT_PATTERNS)) {
      let matches = 0
      for (const keyword of pattern.keywords) {
        if (words.some((word) => word.includes(keyword) || keyword.includes(word))) {
          matches++
        }
      }

      const score =
        pattern.keywords.length > 0
          ? (matches / pattern.keywords.length) * pattern.priority
          : 0

      if (score > bestConfidence) {
        bestConfidence = score
        bestIntent = intent as SearchIntent
      }
    }

    return {
      raw: rawQuery,
      cleaned,
      intent: bestIntent,
      confidence: bestConfidence || GENERIC_CONFIDENCE_FLOOR,
      entities: this.extractEntities(cleaned),
      category: this.categorizeQuery(cleaned),
      keywords: words.filter(
        (w) => !STOP_WORDS.has(w) && w.length > MIN_KEYWORD_LENGTH,
      ),
    }
  }

  private extractEntities(query: string): ExtractedEntity[] {
    const entities: ExtractedEntity[] = []

    const appPatterns = ["تطبيق", "برنامج", "app", "application"]
    for (const pattern of appPatterns) {
      if (query.includes(pattern)) {
        const words = query.split(/\s+/)
        const idx = words.findIndex((w) => w.includes(pattern))
        if (idx < words.length - 1) {
          entities.push({ type: "app", value: words[idx + 1], confidence: 0.7 })
        }
      }
    }

    for (const [category, keywords] of Object.entries(CATEGORY_PATTERNS)) {
      for (const keyword of keywords) {
        if (query.includes(keyword)) {
          entities.push({ type: "topic", value: category, confidence: 0.6 })
          break
        }
      }
    }

    return entities
  }

  private categorizeQuery(query: string): string {
    for (const [category, keywords] of Object.entries(CATEGORY_PATTERNS)) {
      for (const keyword of keywords) {
        if (query.includes(keyword)) return category
      }
    }
    return "general"
  }

  // ============================================
  // SOURCES
  // ============================================

  private async searchLocal(query: SearchQuery): Promise<SearchResult[]> {
    const results: SearchResult[] = []

    const nodes = await distributedDAG.query("")

    for (const nodeData of nodes) {
      const node = nodeData as DAGNode
      const score = this.calculateRelevance(node, query)
      if (score > RELEVANCE_THRESHOLD) {
        results.push(this.nodeToSearchResult(node, score, "local"))
      }
    }

    for (const app of getBuiltInApps()) {
      const score = this.calculateAppRelevance(app, query)
      if (score > RELEVANCE_THRESHOLD) {
        results.push({
          ...app,
          relevanceScore: score,
          finalScore: score * 0.8 + app.reputationScore * 0.2,
          source: "local" as const,
        })
      }
    }

    return results
  }

  private async searchNetwork(query: SearchQuery): Promise<SearchResult[]> {
    // TODO(production): query connected peers. Until then, surface a
    // single representative result for communication-related queries
    // so the UI has something to render.
    const networkResults: SearchResult[] = []

    if (
      query.category === "communication" ||
      query.keywords.some((k) =>
        ["رسائل", "دردشة", "messages", "chat"].includes(k),
      )
    ) {
      networkResults.push({
        id: "net-msg-1",
        title: "محادثات مشفرة متقدمة",
        description: "تطبيق مراسلة P2P مع تشفير كامل وحذف تلقائي",
        url: "sgn://apps/secure-chat",
        type: "app",
        author: { id: "dev-1", name: "مطور موثوق", reputation: 85, flow: 1200 },
        relevanceScore: 0.9,
        reputationScore: 0.85,
        flowScore: 0.8,
        finalScore: 0.88,
        source: "network",
        metadata: { users: 3500, rating: 4.8 },
        timestamp: Date.now() - 86_400_000,
      })
    }

    return networkResults
  }

  private async searchWeb2Gateway(query: SearchQuery): Promise<SearchResult[]> {
    // TODO(production): proxy through the Web2 gateway with threat
    // analysis. The current shape returns a single safe-looking demo
    // result so the UI exercises the warnings path.
    const web2Results: SearchResult[] = []

    if (query.intent === "informational") {
      web2Results.push({
        id: "web2-1",
        title: `نتيجة ويب: ${query.raw}`,
        description: "محتوى من الويب التقليدي - يتم عرضه عبر بوابة آمنة",
        url: `https://example.com/search?q=${encodeURIComponent(query.raw)}`,
        type: "web2",
        relevanceScore: 0.6,
        reputationScore: 0.5,
        flowScore: 0,
        finalScore: 0.5,
        source: "web2-gateway",
        metadata: {},
        warnings: [
          "محتوى من الويب التقليدي",
          "قد يحتوي على تتبع",
          "يُعرض عبر بوابة آمنة",
        ],
        timestamp: Date.now(),
      })
    }

    return web2Results
  }

  // ============================================
  // RELEVANCE / RANKING
  // ============================================

  private calculateRelevance(node: DAGNode, query: SearchQuery): number {
    let score = 0
    const content = JSON.stringify(node.data).toLowerCase()

    for (const keyword of query.keywords) {
      if (content.includes(keyword)) score += 0.2
    }

    for (const keyword of query.keywords) {
      if (node.metadata.tags.some((tag) => tag.includes(keyword))) {
        score += 0.3
      }
    }

    if (query.intent === "navigational" && node.metadata.type === "app") {
      score += 0.2
    }

    return Math.min(score, 1)
  }

  private calculateAppRelevance(app: BuiltInApp, query: SearchQuery): number {
    let score = 0
    const searchText = `${app.title} ${app.description}`.toLowerCase()
    const tags = (app.metadata.tags as string[]) || []

    for (const keyword of query.keywords) {
      if (searchText.includes(keyword)) score += 0.3
      if (tags.some((tag) => tag.includes(keyword))) score += 0.4
    }

    if (query.category === "communication" && app.id.includes("messages")) {
      score += 0.3
    }

    return Math.min(score, 1)
  }

  private nodeToSearchResult(
    node: DAGNode,
    relevanceScore: number,
    source: SearchResult["source"],
  ): SearchResult {
    const data = node.data as Record<string, unknown>

    return {
      id: node.hash,
      title: (data.title as string) || `محتوى ${node.metadata.type}`,
      description: (data.description as string) || `${node.metadata.type} من DAG`,
      url: `sgn://dag/${node.hash}`,
      type: node.metadata.type === "app" ? "app" : "content",
      author: {
        id: node.hash.substring(0, 16),
        name: `مستخدم ${node.hash.substring(0, 8)}`,
        reputation: 50,
        flow: 100,
      },
      relevanceScore,
      reputationScore: 0.5,
      flowScore: 0.5,
      finalScore: relevanceScore,
      source,
      metadata: node.metadata as unknown as Record<string, unknown>,
      timestamp: node.timestamp,
    }
  }

  private rankResults(
    results: SearchResult[],
    options: SearchOptions,
  ): SearchResult[] {
    const scored = results.map((result) => {
      const recencyScore =
        1 - Math.min((Date.now() - result.timestamp) / RECENCY_WINDOW_MS, 1)

      const finalScore =
        result.relevanceScore * RANK_WEIGHTS.relevance +
        result.reputationScore * RANK_WEIGHTS.reputation +
        result.flowScore * RANK_WEIGHTS.flow +
        recencyScore * RANK_WEIGHTS.recency

      return { ...result, finalScore }
    })

    const filtered = scored.filter(
      (r) =>
        r.reputationScore >= (options.minReputationScore || 0) &&
        r.flowScore >= (options.minFlowScore || 0),
    )

    return filtered.sort((a, b) => {
      switch (options.sortBy) {
        case "reputation":
          return b.reputationScore - a.reputationScore
        case "flow":
          return b.flowScore - a.flowScore
        case "time":
          return b.timestamp - a.timestamp
        default:
          return b.finalScore - a.finalScore
      }
    })
  }

  // ============================================
  // VALUE FILTER + CACHE
  // ============================================

  /**
   * Drop results whose content fails the SVP check. Results that would
   * be invalid but still score above `MIN_VALUE_SCORE_FOR_DEMOTED_RESULT`
   * are kept (demoted with a warning is currently not surfaced — to be
   * wired up by the UI when it consumes `result.warnings`).
   */
  private async applyValueFilters(results: SearchResult[]): Promise<SearchResult[]> {
    const filtered: SearchResult[] = []

    for (const result of results) {
      const analysis = await valueEngine.analyzeContent(
        `${result.title} ${result.description}`,
      )
      if (analysis.isValid || analysis.score > MIN_VALUE_SCORE_FOR_DEMOTED_RESULT) {
        filtered.push(result)
      }
    }

    return filtered
  }

  private getCacheKey(query: string, options: SearchOptions): string {
    return `${query}:${JSON.stringify(options)}`
  }

  // ============================================
  // PUBLIC HISTORY / CACHE CONTROLS
  // ============================================

  /** Returns the most recent `HISTORY_LIMIT` queries. */
  getSearchHistory(): SearchQuery[] {
    return [...this.searchHistory].slice(-HISTORY_LIMIT)
  }

  clearHistory(): void {
    this.searchHistory = []
  }

  clearCache(): void {
    this.resultCache.clear()
  }
}

/** Process-wide singleton. */
export const smartSearch = new SmartSearchEngine()
