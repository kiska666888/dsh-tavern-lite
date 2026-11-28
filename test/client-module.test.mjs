import assert from 'node:assert/strict'
import { test } from 'node:test'

/** 极简 React 替身：足够执行组件函数本身（不做真实渲染）。 */
function createFakeReact(options = {}) {
  let hookIndex = 0
  return {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useState(initial) {
      hookIndex += 1
      const value = typeof initial === 'function' ? initial() : initial
      return [hookIndex === (options.openAtHook ?? -1) ? true : value, () => {}]
    },
    useEffect() {},
    useMemo(factory) {
      return factory()
    },
    useRef(value) {
      return { current: value }
    },
    resetHooks() {
      hookIndex = 0
    },
  }
}

/** 收集元素树里的所有字符串。 */
function collectText(node, out = []) {
  if (node === null || node === undefined) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out)
    return out
  }
  if (typeof node === 'object' && Array.isArray(node.children)) {
    for (const child of node.children) collectText(child, out)
  }
  return out
}

/** 收集元素树里的所有 button 元素。 */
function collectButtons(node, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const child of node) collectButtons(child, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (node.type === 'button') out.push(node)
  if (Array.isArray(node.children)) collectButtons(node.children, out)
  return out
}

const SAMPLE_PRESET = JSON.stringify({
  prompts: [
    {
      identifier: '237926d9-4a99-4802-8571-aa7fb1b5c9ad',
      name: '随机头部',
      content: 'Random header text',
      enabled: true,
    },
    { identifier: 'jailbreak-entry', name: 'Jailbreak', content: 'Jailbreak text', enabled: true },
    { identifier: 'off-entry', name: 'NSFW', content: 'Preset-off entry', enabled: false },
  ],
  prompt_order: [
    {
      character_id: 100001,
      order: [
        { identifier: '237926d9-4a99-4802-8571-aa7fb1b5c9ad', enabled: true },
        { identifier: 'jailbreak-entry', enabled: true },
        { identifier: 'off-entry', enabled: false },
      ],
    },
  ],
})

test('client 模块注册配置页与输入栏浮窗', async () => {
  let definition
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }

  const React = createFakeReact()
  await import('../client.js')
  assert.ok(definition, 'window.__ModuleLoader__.load 应被调用')
  assert.equal(definition.id, 'dsh-tavern-lite')

  const plugin = definition.factory((id) => {
    assert.equal(id, 'react')
    return React
  })
  assert.deepEqual(plugin.inject, ['slots', 'configForms'])

  const registrations = []
  const form = {
    getSnapshot: () => ({ status: 'ready', value: {}, writable: true }),
    subscribe: () => () => {},
    mutate: async () => true,
    set: async () => true,
  }
  const ctx = {
    configForms: {
      get(namespace) {
        assert.equal(namespace, 'dsh-tavern-lite')
        return form
      },
      whileServed(namespaces, register) {
        assert.deepEqual(namespaces, ['dsh-tavern-lite'])
        return register(new Set(namespaces))
      },
    },
    slots: {
      inject(_name, callback) {
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
    effect(callback) {
      const dispose = callback()
      assert.equal(typeof dispose, 'function')
    },
  }

  plugin.apply(ctx)
  assert.equal(registrations.length, 2)
  assert.equal(registrations[0].options.name, 'plugins.bundle.config')
  assert.equal(registrations[0].options.key, 'dsh-tavern-lite')
  assert.equal(typeof registrations[0].component, 'function')
  assert.equal(registrations[1].options.name, 'conversation.input.right')
  assert.equal(registrations[1].options.id, 'tavern-lite-preset')
  assert.equal(typeof registrations[1].component, 'function')
})

test('配置页组件可以渲染角色/预设/开关表单', async () => {
  let definition
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }
  await import(new URL('../client.js', import.meta.url).href + '?config-render')
  assert.ok(definition)

  const React = createFakeReact()
  const plugin = definition.factory(() => React)
  const registrations = []
  const form = {
    getSnapshot: () => ({
      status: 'ready',
      writable: true,
      value: {
        userName: '旅人',
        activeCharacter: 'su-ning',
        characters: [{ id: 'su-ning', name: '苏柠', prompt: '人设' }],
        presetName: '示例预设',
        presetJson: SAMPLE_PRESET,
        extraPrompt: '测试小偏好',
        disabledEntries: [],
        maxPromptChars: 0,
      },
    }),
    subscribe: () => () => {},
    mutate: async () => true,
    set: async () => true,
  }
  const ctx = {
    configForms: {
      get: () => form,
      whileServed: (_namespaces, register) => register(new Set(['dsh-tavern-lite'])),
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
    effect: (callback) => {
      callback()
    },
  }
  plugin.apply(ctx)
  const page = registrations.find((entry) => entry.options.name === 'plugins.bundle.config')
  assert.ok(page)
  React.resetHooks()
  const wrapper = page.component({ entryKey: 'dsh-tavern-lite' })
  const tree = wrapper.type(wrapper.props)
  assert.ok(tree)
  const text = collectText(tree).join('\n')
  assert.ok(text.includes('角色'))
  assert.ok(text.includes('SillyTavern 预设'))
  assert.ok(text.includes('小偏好'))
  assert.ok(text.includes('条目开关'))
  assert.ok(text.includes('保存'))
})

test('浮窗组件可以渲染按钮与面板，并列出条目', async () => {
  let definition
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }

  // 用查询串绕开 ESM 缓存，重新执行一次 client.js 以捕获 load 调用。
  await import(new URL('../client.js', import.meta.url).href + '?panel-render')
  assert.ok(definition)

  // 每个 factory 调用都会用传入的 React 重新创建组件；这里用“面板默认打开”的替身。
  const React = createFakeReact({ openAtHook: 2 }) // 第 2 个 useState 是 open
  const plugin = definition.factory((id) => {
    assert.equal(id, 'react')
    return React
  })

  const registrations = []
  const mutateCalls = []
  const form = {
    getSnapshot: () => ({
      status: 'ready',
      writable: true,
      value: {
        userName: '旅人',
        activeCharacter: 'su-ning',
        characters: [{ id: 'su-ning', name: '苏柠', prompt: '你是{{char}}。' }],
        presetName: '示例预设',
        presetJson: SAMPLE_PRESET,
        extraPrompt: '测试小偏好',
        disabledEntries: ['jailbreak-entry'],
        maxPromptChars: 0,
      },
    }),
    subscribe: () => () => {},
    mutate: async (ops) => {
      mutateCalls.push(ops)
      return true
    },
    set: async () => true,
  }
  const ctx = {
    configForms: {
      get: () => form,
      whileServed: (_namespaces, register) => register(new Set(['dsh-tavern-lite'])),
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
    effect: (callback) => {
      callback()
    },
  }
  plugin.apply(ctx)
  const panel = registrations.find((entry) => entry.options.name === 'conversation.input.right')
  assert.ok(panel, '应注册 conversation.input.right')

  React.resetHooks()
  const wrapper = panel.component({
    form,
    sessionId: 'session-1',
    useSessions: (selector) => selector({ byId: { 'session-1': { projectionValues: { agentPreset: 'tavern' } } } }),
  })
  assert.ok(wrapper, '应渲染浮窗入口元素')
  const tree = wrapper.type(wrapper.props)
  assert.ok(tree, '酒馆会话应渲染浮窗入口')
  const text = collectText(tree).join('\n')
  assert.ok(text.includes('全部开'), '面板应包含全部开')
  assert.ok(text.includes('全部关'), '面板应包含全部关')
  assert.ok(text.includes('随机头部'), '面板应显示预设里的条目标题（name）')
  assert.ok(text.includes('Jailbreak'), '面板应显示第二个条目的标题')
  assert.ok(!text.includes('237926d9-4a99-4802-8571-aa7fb1b5c9ad'), '不应把 UUID identifier 当标题')
  assert.ok(text.includes('小偏好'), '面板应包含小偏好输入区')

  // 删除：第 2 个“删”对应 Jailbreak
  const deleteButtons = collectButtons(tree).filter((button) => collectText(button).join('').includes('删'))
  assert.equal(deleteButtons.length, 3, '每条条目应有一个删除按钮')
  await deleteButtons[1].props.onClick()
  assert.equal(mutateCalls.length, 1, '删除应写一次原子配置')
  const presetOp = mutateCalls[0].find((op) => op.path[0] === 'presetJson')
  const disabledOp = mutateCalls[0].find((op) => op.path[0] === 'disabledEntries')
  assert.ok(presetOp && disabledOp, '删除应同时更新 presetJson 与 disabledEntries')
  const nextPreset = JSON.parse(presetOp.value)
  assert.ok(!nextPreset.prompts.some((prompt) => prompt.identifier === 'jailbreak-entry'), 'prompts 里应移除该条')
  assert.ok(
    nextPreset.prompts.some((prompt) => prompt.identifier === '237926d9-4a99-4802-8571-aa7fb1b5c9ad'),
    '其它条目应保留',
  )
  assert.ok(
    !nextPreset.prompt_order[0].order.some((item) => item.identifier === 'jailbreak-entry'),
    'prompt_order 里也应移除该条',
  )
  assert.deepEqual(disabledOp.value, [], '删除时应清理 disabledEntries')

  // 非酒馆会话：不渲染
  React.resetHooks()
  const otherElement = panel.component({
    form,
    sessionId: 'session-2',
    useSessions: (selector) => selector({ byId: { 'session-2': { projectionValues: { agentPreset: 'standard' } } } }),
  })
  const other = otherElement.type(otherElement.props)
  assert.equal(other, null, '非酒馆会话不应显示浮窗')

  // 未知 preset（列表未加载）：仍然渲染，避免误藏
  React.resetHooks()
  const unknownElement = panel.component({
    form,
    sessionId: 'session-3',
    useSessions: (selector) => selector({ byId: {} }),
  })
  const unknown = unknownElement.type(unknownElement.props)
  assert.ok(unknown, '读不到 preset 时应回退为显示')
})
