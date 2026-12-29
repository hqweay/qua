/**
 * **设置 · AI · 内置 Agent 探测状态**：主进程真实检测结果的一份共享读模型。
 *
 * 打开 AI 设置、切到 Agent 页或点重新检测都走这里：在途去重、结果归一、
 * 失败退回不可用状态，只有「已安装 + 已登录」才同步成模型配置。
 * 视图只订阅这一份状态，避免同一次检测被两个入口各拉一遍或各画一份。
 */
import {
  CLI_AGENTS,
  sanitizeAgentDetections,
  syncAgentConfigs,
  type AgentDetection,
  type AgentErrorCode,
  type AgentLoginResult,
} from '../../core/ai/agents.ts'
import type { AiPrefs, CliAgentId } from '../../core/ai/config.ts'
import { sameValue } from '../../core/infra/same-value.ts'

export interface AiAgentsBridge {
  detectAgents?: (
    overrides?: Partial<Record<CliAgentId, string>>,
    options?: { force?: boolean },
  ) => Promise<AgentDetection[]>
  loginAgent?: (id: CliAgentId, command?: string) => Promise<AgentLoginResult>
  agentsSupported?: () => boolean
}

export interface AgentDetectionDeps extends AiAgentsBridge {
  ai: () => AiPrefs
  saveAi: (next: AiPrefs) => void
}

export type AgentDetectionRefreshKind = 'silent' | 'explicit'

type Listener = (kind: AgentDetectionRefreshKind) => void
interface DetectionRun {
  task: Promise<void>
  followup?: AgentDetectionRefreshKind
}

export function unknownDetection(id: CliAgentId, error?: AgentErrorCode): AgentDetection {
  const def = CLI_AGENTS.find((d) => d.id === id) ?? CLI_AGENTS[0]
  return {
    id,
    install: error ? 'error' : 'missing',
    command: def.command,
    login: 'unknown',
    models: [],
    configFound: false,
    ...(error ? { error } : {}),
  }
}

export class AgentDetectionStore {
  private readonly deps: AgentDetectionDeps
  private readonly detections = new Map<CliAgentId, AgentDetection>()
  private readonly listeners = new Set<Listener>()
  private loaded = false
  private refreshing: DetectionRun | undefined
  private disposed = false

  constructor(deps: AgentDetectionDeps) {
    this.deps = deps
  }

  supported(): boolean {
    return this.deps.agentsSupported ? this.deps.agentsSupported() : this.deps.detectAgents !== undefined
  }

  isLoaded(): boolean {
    return this.loaded
  }

  detection(id: CliAgentId): AgentDetection {
    return this.detections.get(id) ?? unknownDetection(id)
  }

  detectionsOf(): AgentDetection[] {
    return CLI_AGENTS.map((def) => this.detection(def.id))
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): void {
    this.disposed = true
    this.listeners.clear()
  }

  private notify(kind: AgentDetectionRefreshKind): void {
    if (this.disposed) return
    for (const listener of [...this.listeners]) listener(kind)
  }

  private applyConfigs(detections: readonly AgentDetection[]): void {
    const next = syncAgentConfigs(this.deps.ai(), detections)
    if (!sameValue(next.configs, this.deps.ai().configs)) {
      this.deps.saveAi(next)
    }
  }

  private applyDetections(detections: readonly AgentDetection[], kind: AgentDetectionRefreshKind): void {
    const map = new Map<CliAgentId, AgentDetection>()
    for (const def of CLI_AGENTS) {
      map.set(def.id, detections.find((item) => item.id === def.id) ?? unknownDetection(def.id))
    }
    for (const def of CLI_AGENTS) this.detections.set(def.id, map.get(def.id)!)
    this.loaded = true
    this.applyConfigs([...map.values()])
    this.notify(kind)
  }

  private overrides(): Partial<Record<CliAgentId, string>> {
    const out: Partial<Record<CliAgentId, string>> = {}
    for (const def of CLI_AGENTS) {
      const cmd = this.deps.ai().cliAgents?.[def.id]?.command?.trim()
      if (cmd) out[def.id] = cmd
    }
    return out
  }

  /** 首次打开时静默检一次；已有结果不重复拉起（显式刷新走 refresh） */
  async ensure(): Promise<void> {
    if (this.loaded) return
    await this.refresh('silent')
  }

  async refresh(kind: AgentDetectionRefreshKind = 'silent', force = false): Promise<void> {
    if (this.disposed) return
    if (!this.supported()) {
      if (!this.loaded) {
        this.loaded = true
        this.applyConfigs([])
        this.notify(kind)
      }
      return
    }
    if (this.refreshing) {
      if (kind === 'explicit') this.refreshing.followup = kind
      else if (force) this.refreshing.followup ??= kind
      return this.refreshing.task
    }
    const run: DetectionRun = { task: Promise.resolve() }
    this.refreshing = run
    run.task = this.detectCurrent(run, kind, force)
    await run.task
  }

  private async detectCurrent(run: DetectionRun, kind: AgentDetectionRefreshKind, force: boolean): Promise<void> {
    const detect = this.deps.detectAgents
    try {
      while (!this.disposed) {
        const overrides = this.overrides()
        let detections: AgentDetection[]
        try {
          detections = detect
            ? sanitizeAgentDetections(await detect(
                Object.keys(overrides).length > 0 ? overrides : undefined,
                kind === 'explicit' || force ? { force: true } : undefined,
              ))
            : []
        } catch {
          detections = CLI_AGENTS.map((def) => unknownDetection(def.id, 'spawn-failed'))
        }
        if (this.disposed) return
        // 保存命令或完成登录后，旧检测不能回写偏好，也不能覆盖正在编辑的表单。
        if (!run.followup && sameValue(overrides, this.overrides())) {
          this.refreshing = undefined
          this.applyDetections(detections, kind)
          return
        }
        if (run.followup === 'explicit') kind = 'explicit'
        delete run.followup
        force = true
      }
    } finally {
      if (this.refreshing === run) this.refreshing = undefined
    }
  }
}

