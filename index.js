/**
 * 酒馆 Lite — Host 半侧。
 *
 * 这个插件只做一件事：把「一个角色人设 + 一份 SillyTavern 预设里勾选的条目」
 * 组装成使用 `tavern` agent preset 的会话的系统提示词。
 *
 * 工作方式：
 * 1. 插件是 profile 级别的 Host 插件，配置项（角色、预设 JSON、条目开关）由
 *    DSH 的设置页自动生成表单来编辑；字段全部 `.volatile()`，设置页保存后
 *    运行时配置对象就地更新，不需要重启。
 * 2. `agent/created` 时检查该会话的 preset id，只有 `tavern` 会话才注册提示词；
 *    注册走 `agent.ctx.systemPrompt.section({ complete: true })`，因此只影响该
 *    会话，且会把 DSH 默认身份/工具 guidance 整段替换掉。
 * 3. 该 section 的 `text` 是每步求值的同步函数：读当前配置 → 拼文本。空串会被
 *    DSH 的 renderPrompt 丢弃，所以「没有配置」等价于「没有系统提示词」。
 *
 * 兼容性：SillyTavern 预设只消费 `prompts[]` 与 `prompt_order[]` 两个字段，
 * `injection_position/depth`、采样器、正则、世界书等一律忽略——这是"极简版"
 * 的边界，不是遗漏。
 */

const PRESET_ID = 'tavern'
const PROMPT_SECTION = 'tavern:prompt'
const DEFAULT_USER_NAME = '用户'
const LOG_NS = 'tavern-lite'

/**
 * schemastery 从本包自带的 node_modules 解析（构建时从 DSH 安装目录取出），
 * 这样第三方插件不必依赖 profile 的安装环境。解析失败时退化为无 Config：
 * 插件仍能工作，只是设置页不再生成表单。
 */
let z
try {
  z = (await import('@deepseek-ai/schemastery')).default
} catch {
  z = undefined
}

export const name = 'tavern-lite'
export const inject = ['systemPrompt']

const characterSchema = z?.object({
  id: z.string().required().description('角色 id：小写字母、数字、连字符'),
  name: z.string().required().description('角色名，替换提示词里的 {{char}}'),
  prompt: z.string().default('').role('textarea').description('人设提示词，可留空'),
})

export const Config = z
  ? z.object({
      userName: z.string().default(DEFAULT_USER_NAME).volatile().description('替换提示词里的 {{user}}'),
      activeCharacter: z.string().default('').volatile().description('当前角色 id；留空则只用预设条目'),
      characters: z
        .array(characterSchema)
        .default([])
        .volatile()
        .description('角色列表；在设置里新增条目并填 id / name / prompt'),
      presetName: z.string().default('').volatile().description('预设名称，仅用于识别'),
      presetJson: z.string().default('').role('textarea').volatile().description('SillyTavern 预设 JSON 全文'),
      extraPrompt: z.string().default('').role('textarea').volatile().description('小偏好：追加到系统提示词末尾'),
      disabledEntries: z.array(z.string()).default([]).volatile().description('要关闭的条目 identifier'),
      maxPromptChars: z.number().default(0).volatile().description('系统提示词字符上限，0 = 不限制'),
    })
  : undefined

/** 当前运行实例的配置引用；volatile 更新会就地改这个对象的字段。 */
let current = {}

/** 预设 JSON 解析缓存，避免每步都 JSON.parse。 */
let presetCacheRaw
let presetCacheValue

/**
 * @param {string} raw
 * @returns {any | null}
 */
function parsePreset(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return null
  if (text === presetCacheRaw) return presetCacheValue
  presetCacheRaw = text
  try {
    presetCacheValue = JSON.parse(text)
  } catch {
    presetCacheValue = null
  }
  return presetCacheValue
}

/**
 * Cordis 把 `.volatile()` 字段包成 Volatile ref（有 `.get()`）；普通配置是明文。
 * @param {any} value
 * @returns {any}
 */
function unwrap(value) {
  return value && typeof value.get === 'function' ? value.get() : value
}

/** @param {any} prompt */
function promptTextOf(prompt) {
  if (!prompt || typeof prompt !== 'object') return ''
  for (const key of ['content', 'system_prompt', 'systemPrompt', 'prompt']) {
    const value = prompt[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

/**
 * 把 SillyTavern 预设摊平成有序条目。
 * - 有 `prompt_order` 时按它的顺序，`enabled` 以 prompt_order 为准；
 * - 没有 `prompt_order` 时按 `prompts[]` 自身顺序与 enabled；
 * - `prompt_order` 是数组（每个 character_id 一组），优先取 100001，否则取最后一组。
 * @param {any} preset
 * @returns {{ identifier: string, enabled: boolean, text: string }[]}
 */
export function orderedEntries(preset) {
  if (!preset || typeof preset !== 'object') return []
  const prompts = Array.isArray(preset.prompts) ? preset.prompts : []

  /** @type {Map<string, any>} */
  const byIdentifier = new Map()
  for (const prompt of prompts) {
    if (!prompt || typeof prompt !== 'object') continue
    const identifier = prompt.identifier ?? prompt.id ?? prompt.name
    if (typeof identifier !== 'string' || !identifier) continue
    if (!byIdentifier.has(identifier)) byIdentifier.set(identifier, prompt)
  }

  const groups = Array.isArray(preset.prompt_order) ? preset.prompt_order : []
  let order = []
  if (groups.length > 0) {
    const preferred = groups.find((group) => String(group?.character_id) === '100001') ?? groups[groups.length - 1]
    if (Array.isArray(preferred?.order)) order = preferred.order
  }

  if (order.length === 0) {
    return prompts
      .filter((prompt) => prompt && typeof prompt === 'object')
      .map((prompt, index) => ({
        identifier: String(prompt.identifier ?? prompt.id ?? prompt.name ?? `entry-${index}`),
        enabled: prompt.enabled !== false,
        text: promptTextOf(prompt),
      }))
  }

  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {{ identifier: string, enabled: boolean, text: string }[]} */
  const entries = []
  for (const item of order) {
    if (!item || typeof item !== 'object') continue
    const identifier = typeof item.identifier === 'string' ? item.identifier : ''
    if (!identifier || seen.has(identifier)) continue
    const prompt = byIdentifier.get(identifier)
    if (!prompt) continue
    seen.add(identifier)
    entries.push({
      identifier,
      enabled: item.enabled !== false && prompt.enabled !== false,
      text: promptTextOf(prompt),
    })
  }
  // prompt_order 没提到的条目：放在末尾，沿用它自己的 enabled。
  prompts.forEach((prompt, index) => {
    if (!prompt || typeof prompt !== 'object') return
    const identifier = String(prompt.identifier ?? prompt.id ?? prompt.name ?? `entry-${index}`)
    if (seen.has(identifier)) return
    seen.add(identifier)
    entries.push({ identifier, enabled: prompt.enabled !== false, text: promptTextOf(prompt) })
  })
  return entries
}

/**
 * 展开最常见的两个酒馆宏；其余 `{{...}}` 原样保留（section 用 interpolate:false）。
 * @param {string} text
 * @param {string} charName
 * @param {string} userName
 */
export function expandMacros(text, charName, userName) {
  if (typeof text !== 'string' || !text) return ''
  return text
    .replace(/\{\{\s*(?:char|character)\s*\}\}/gi, charName)
    .replace(/\{\{\s*user\s*\}\}/gi, userName)
}

/**
 * 纯函数：把配置对象组装成系统提示词。抛错时由调用方兜底成空串。
 * @param {any} config
 * @returns {string}
 */
export function composePrompt(config) {
  const cfg = config && typeof config === 'object' ? config : {}
  const rawCharacters = unwrap(cfg.characters)
  const characters = Array.isArray(rawCharacters) ? rawCharacters : []
  const rawActive = unwrap(cfg.activeCharacter)
  const activeId = typeof rawActive === 'string' ? rawActive : ''
  const character = characters.find((item) => item && item.id === activeId) ?? null
  const rawUserName = unwrap(cfg.userName)
  const userName = typeof rawUserName === 'string' && rawUserName ? rawUserName : DEFAULT_USER_NAME
  const charName = typeof character?.name === 'string' ? character.name : ''

  const parts = []
  if (character && typeof character.prompt === 'string' && character.prompt.trim()) {
    parts.push(expandMacros(character.prompt, charName, userName).trim())
  }

  const preset = parsePreset(unwrap(cfg.presetJson))
  const rawDisabled = unwrap(cfg.disabledEntries)
  const disabled = new Set(Array.isArray(rawDisabled) ? rawDisabled : [])
  for (const entry of orderedEntries(preset)) {
    if (!entry.enabled || disabled.has(entry.identifier)) continue
    const text = expandMacros(entry.text, charName, userName).trim()
    if (text) parts.push(text)
  }

  // 用户自己的小偏好：永远追加在最后，置后更容易被模型遵守。
  const rawExtra = unwrap(cfg.extraPrompt)
  const extra = typeof rawExtra === 'string' ? rawExtra.trim() : ''
  if (extra) parts.push(expandMacros(extra, charName, userName))

  let prompt = parts.filter(Boolean).join('\n\n')
  const cap = Number(unwrap(cfg.maxPromptChars))
  if (Number.isFinite(cap) && cap > 0 && prompt.length > cap) prompt = prompt.slice(0, cap)
  return prompt
}

/**
 * @param {import('cordis').Context} ctx
 * @param {any} config
 */
export function apply(ctx, config) {
  current = config && typeof config === 'object' ? config : {}

  /** @type {Map<string, () => void>} */
  const registrations = new Map()

  let logger
  try {
    logger = typeof ctx.logger === 'function' ? ctx.logger(LOG_NS) : undefined
  } catch {
    logger = undefined
  }
  /** @param {string} message */
  const warn = (message) => {
    try {
      logger?.warn?.(message)
    } catch {
      /* 日志失败不能影响提示词组装 */
    }
  }

  /**
   * 读取会话当前的 agent preset id。
   * 创建头只在“创建时就带 preset”时有值；空白会话里换 preset 只追加
   * `agent-preset/selected` 事件，所以优先读 `agentPreset` 投影。
   * @param {any} agent
   * @returns {string | undefined}
   */
  const presetIdOf = (agent) => {
    try {
      const projections = ctx.get?.('sessionProjections')
      const projected = projections?.stateOf?.(agent?.session, 'agentPreset')
      if (typeof projected === 'string' && projected) return projected
    } catch {
      /* 投影不可用时退回创建头 */
    }
    try {
      return agent?.session?.header?.agentPreset
    } catch {
      return undefined
    }
  }

  /**
   * 是否属于酒馆会话。
   * @param {any} agent
   */
  const isTavernAgent = (agent) => presetIdOf(agent) === PRESET_ID

  /**
   * 取消一个会话的注册（例如空白会话里又切回了标准 preset）。
   * @param {any} agent
   */
  const disposeFor = (agent) => {
    const dispose = registrations.get(agent?.id)
    if (!dispose) return
    registrations.delete(agent.id)
    dispose()
  }

  /**
   * 给一个会话注册「整段接管」的系统提示词段。
   * @param {any} agent
   */
  const registerFor = (agent) => {
    if (!agent || typeof agent.id !== 'string' || registrations.has(agent.id)) return
    if (!isTavernAgent(agent)) return
    const scope = agent.ctx
    if (!scope?.systemPrompt?.section) return

    const disposeSection = scope.systemPrompt.section({
      name: PROMPT_SECTION,
      order: 0,
      complete: true,
      interpolate: false,
      text: () => {
        try {
          return composePrompt(current)
        } catch (error) {
          warn(`组装系统提示词失败：${String(error)}`)
          return ''
        }
      },
    })
    const disposeContext = scope.systemPrompt.suppressRuntimeContext()

    // 工作目录是 required 运行时上下文，suppressRuntimeContext() 抑制不掉；
    // 用同名 context（agent 作用域遮蔽全局）把它换成空文本来去掉这条 user 快照。
    // 名字取自 @deepseek-ai/dsh-working-directory；若将来改名，这里只是多一个
    // 空 context，不会有副作用。
    let disposeWorkingDirectory
    try {
      disposeWorkingDirectory = scope.systemPrompt.context({
        name: 'working-directory:current',
        order: 100,
        required: true,
        interpolate: false,
        text: '',
      })
    } catch (error) {
      warn(`遮蔽工作目录上下文失败：${String(error)}`)
    }

    registrations.set(agent.id, () => {
      try {
        disposeSection()
      } catch {
        /* 已随 agent 释放 */
      }
      try {
        disposeContext()
      } catch {
        /* 已随 agent 释放 */
      }
      try {
        disposeWorkingDirectory?.()
      } catch {
        /* 已随 agent 释放 */
      }
    })
  }

  ctx.on('agent/created', ({ agent }) => {
    try {
      registerFor(agent)
    } catch (error) {
      warn(`agent/created 注册失败：${String(error)}`)
    }
  })

  // 新建会话时预设可能是创建后再选的：不重建 agent，所以不能只依赖 agent/created。
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'agent-preset/selected') return
    try {
      const agent = ctx.get?.('agents')?.get?.(session?.id)
      if (!agent) return
      if (isTavernAgent(agent)) registerFor(agent)
      else disposeFor(agent)
    } catch (error) {
      warn(`响应 preset 切换失败：${String(error)}`)
    }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    disposeFor(agent)
  })

  // 插件在会话已存在之后才加载（例如 HMR 重载）时，补注册一次。
  ctx.inject(['agents'], (scope) => {
    try {
      for (const agent of scope.agents.list()) registerFor(agent)
    } catch (error) {
      warn(`补注册已有会话失败：${String(error)}`)
    }
  })

  ctx.effect(
    () => () => {
      for (const dispose of registrations.values()) {
        try {
          dispose()
        } catch {
          /* 尽力清理 */
        }
      }
      registrations.clear()
    },
    'tavern-lite.registrations()',
  )
}
