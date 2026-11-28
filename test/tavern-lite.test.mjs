import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { apply, composePrompt, expandMacros, orderedEntries } from '../index.js'

const sample = JSON.parse(readFileSync(new URL('./fixtures/sample-preset.json', import.meta.url), 'utf8'))

const character = {
  id: 'su-ning',
  name: '苏柠',
  prompt: '你是{{char}}，正在和{{user}}聊天。',
}

/** @param {Partial<Record<string, any>>} overrides */
function config(overrides = {}) {
  return {
    userName: '旅人',
    activeCharacter: character.id,
    characters: [character],
    presetName: 'sample',
    presetJson: JSON.stringify(sample),
    disabledEntries: [],
    maxPromptChars: 0,
    ...overrides,
  }
}

test('orderedEntries 按 prompt_order 排序，enabled 以 order 为准', () => {
  const entries = orderedEntries(sample)
  assert.deepEqual(
    entries.map((entry) => [entry.identifier, entry.enabled]),
    [
      ['main', true],
      ['jailbreak', true],
      ['enhanceDefinitions', false],
      ['nsfw', false],
    ],
  )
})

test('orderedEntries 没有 prompt_order 时退回 prompts[] 顺序', () => {
  const preset = {
    prompts: [
      { identifier: 'a', content: 'A', enabled: true },
      { identifier: 'b', content: 'B', enabled: false },
    ],
  }
  assert.deepEqual(
    orderedEntries(preset).map((entry) => [entry.identifier, entry.enabled]),
    [
      ['a', true],
      ['b', false],
    ],
  )
})

test('composePrompt 拼出角色人设 + 勾选条目，并展开宏', () => {
  const prompt = composePrompt(config())
  assert.equal(
    prompt,
    [
      '你是苏柠，正在和旅人聊天。',
      "Write 苏柠's next reply in a fictional chat between 苏柠 and 旅人. Stay in character.",
      '[Stay in character. Never speak for 旅人.]',
    ].join('\n\n'),
  )
})

test('disabledEntries 覆盖预设里的 enabled', () => {
  const prompt = composePrompt(config({ disabledEntries: ['jailbreak'] }))
  assert.equal(
    prompt,
    [
      '你是苏柠，正在和旅人聊天。',
      "Write 苏柠's next reply in a fictional chat between 苏柠 and 旅人. Stay in character.",
    ].join('\n\n'),
  )
})

test('没有角色时只用预设条目', () => {
  const prompt = composePrompt(config({ activeCharacter: 'missing' }))
  assert.ok(prompt.includes("Write 's next reply in a fictional chat between  and 旅人. Stay in character."))
  assert.ok(prompt.includes('[Stay in character. Never speak for 旅人.]'))
  assert.ok(!prompt.includes('你是'))
})

test('预设 JSON 非法时退化为仅角色人设', () => {
  const prompt = composePrompt(config({ presetJson: '{ not json' }))
  assert.equal(prompt, '你是苏柠，正在和旅人聊天。')
})

test('空配置产出空提示词', () => {
  assert.equal(composePrompt({}), '')
  assert.equal(composePrompt(undefined), '')
})

test('extraPrompt 追加在提示词末尾并展开宏', () => {
  const prompt = composePrompt(config({ extraPrompt: '多写环境描写，多用{{user}}的视角。' }))
  assert.ok(prompt.endsWith('多写环境描写，多用旅人的视角。'), '小偏好应在最后')
})

test('maxPromptChars 截断', () => {
  const prompt = composePrompt(config({ maxPromptChars: 5 }))
  assert.equal(prompt, '你是苏柠，')
})

test('volatile ref 被解包（模拟 Cordis 运行时）', () => {
  const volatile = (value) => ({ get: () => value })
  const prompt = composePrompt({
    userName: volatile('旅人'),
    activeCharacter: volatile(character.id),
    characters: volatile([character]),
    presetJson: volatile(JSON.stringify(sample)),
    disabledEntries: volatile([]),
    maxPromptChars: volatile(0),
  })
  assert.equal(prompt, composePrompt(config()))
})

test('expandMacros 只替换 char/user，其余原样', () => {
  assert.equal(expandMacros('{{char}}/{{user}}/{{random}}', 'A', 'B'), 'A/B/{{random}}')
})

test('apply 只为 tavern 会话注册 complete 段，并在会话释放时清理', () => {
  const handlers = new Map()
  const ctx = {
    on(name, callback) {
      const list = handlers.get(name) ?? []
      list.push(callback)
      handlers.set(name, list)
    },
    inject(_services, callback) {
      callback({ agents: { list: () => [] } })
    },
    effect(callback) {
      const dispose = callback()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    logger() {
      return { warn() {} }
    },
  }
  const fire = (name, payload) => {
    for (const callback of handlers.get(name) ?? []) callback(payload)
  }

  const sections = []
  const scope = {
    systemPrompt: {
      section(options) {
        sections.push(options)
        return () => {
          options.disposed = true
        }
      },
      suppressRuntimeContext() {
        return () => {}
      },
    },
  }

  apply(ctx, config())
  assert.equal(sections.length, 0)

  const tavernAgent = { id: 'session-1', session: { header: { agentPreset: 'tavern' } }, ctx: scope }
  fire('agent/created', { agent: tavernAgent })
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'tavern:prompt')
  assert.equal(sections[0].complete, true)
  assert.equal(sections[0].interpolate, false)
  assert.equal(sections[0].text(), composePrompt(config()))

  const codingAgent = { id: 'session-2', session: { header: { agentPreset: 'standard' } }, ctx: { systemPrompt: scope.systemPrompt } }
  fire('agent/created', { agent: codingAgent })
  assert.equal(sections.length, 1, '非 tavern 会话不应注册提示词')

  fire('agent/disposed', { agent: tavernAgent })
  assert.equal(sections[0].disposed, true)
})

test('空白会话后选的 tavern preset 也能注册（读投影，而不是创建头）', () => {
  const handlers = new Map()
  const agentsById = new Map()
  let preset = 'standard'

  const ctx = {
    on(name, callback) {
      const list = handlers.get(name) ?? []
      list.push(callback)
      handlers.set(name, list)
    },
    inject(_services, callback) {
      callback({ agents: { list: () => [] } })
    },
    effect(callback) {
      const dispose = callback()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    logger() {
      return { warn() {} }
    },
    get(name) {
      if (name === 'sessionProjections') {
        return { stateOf: (_session, key) => (key === 'agentPreset' ? preset : undefined) }
      }
      if (name === 'agents') return { get: (id) => agentsById.get(id) }
      return undefined
    },
  }
  const fire = (name, ...args) => {
    for (const callback of handlers.get(name) ?? []) callback(...args)
  }

  const sections = []
  const scope = {
    systemPrompt: {
      section(options) {
        sections.push(options)
        return () => {
          options.disposed = true
        }
      },
      suppressRuntimeContext() {
        return () => {}
      },
    },
  }

  apply(ctx, config())
  const session = { id: 'session-late', header: {} }
  const agent = { id: 'session-late', session, ctx: scope }
  agentsById.set(agent.id, agent)

  fire('agent/created', { agent })
  assert.equal(sections.length, 0, '创建时没有 preset，不应注册')

  preset = 'tavern'
  fire('session/event', session, { type: 'agent-preset/selected', data: { agentPreset: 'tavern' } })
  assert.equal(sections.length, 1, '空白会话后选 tavern 时应补注册')
  assert.equal(sections[0].text(), composePrompt(config()))

  preset = 'standard'
  fire('session/event', session, { type: 'agent-preset/selected', data: { agentPreset: 'standard' } })
  assert.equal(sections[0].disposed, true, '切回标准预设时应注销')
})
