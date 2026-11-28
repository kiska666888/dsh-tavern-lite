/**
 * 酒馆 Lite — Client 半侧：插件页里的配置页。
 *
 * 这是「第一步」里唯一需要的 UI：在 Web 侧栏「插件」→ dsh-tavern-lite 详情页里
 * 编辑角色、粘贴 SillyTavern 预设 JSON、逐条开关条目。读写通过 Host 的 settings
 * 表单（ctx.configForms），字段是 volatile 的，保存后宿主插件下一步就能读到新值。
 *
 * 浏览器产物是惰性 factory：id 必须等于包名，React 由宿主模块表提供。
 */
window.__ModuleLoader__.load({
  id: 'dsh-tavern-lite',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PACKAGE_NAME = 'dsh-tavern-lite'
    const NAMESPACE = 'dsh-tavern-lite'
    const DEFAULT_USER = '用户'

    /** @param {any} value */
    function normalize(value) {
      const source = value && typeof value === 'object' ? value : {}
      return {
        userName: typeof source.userName === 'string' && source.userName ? source.userName : DEFAULT_USER,
        activeCharacter: typeof source.activeCharacter === 'string' ? source.activeCharacter : '',
        characters: Array.isArray(source.characters)
          ? source.characters.map((item) => ({
              id: typeof item?.id === 'string' ? item.id : '',
              name: typeof item?.name === 'string' ? item.name : '',
              prompt: typeof item?.prompt === 'string' ? item.prompt : '',
            }))
          : [],
        presetName: typeof source.presetName === 'string' ? source.presetName : '',
        presetJson: typeof source.presetJson === 'string' ? source.presetJson : '',
        extraPrompt: typeof source.extraPrompt === 'string' ? source.extraPrompt : '',
        disabledEntries: Array.isArray(source.disabledEntries) ? source.disabledEntries.map(String) : [],
        maxPromptChars: Number.isFinite(source.maxPromptChars) ? source.maxPromptChars : 0,
      }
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

    /** 与 index.js 的 orderedEntries 保持同一套规则。 @param {any} preset */
    function orderedEntries(preset) {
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
            name: typeof prompt.name === 'string' ? prompt.name : '',
            enabled: prompt.enabled !== false,
            text: promptTextOf(prompt),
          }))
      }
      /** @type {Set<string>} */
      const seen = new Set()
      /** @type {{ identifier: string, name: string, enabled: boolean, text: string }[]} */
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
          name: typeof prompt.name === 'string' ? prompt.name : '',
          enabled: item.enabled !== false && prompt.enabled !== false,
          text: promptTextOf(prompt),
        })
      }
      prompts.forEach((prompt, index) => {
        if (!prompt || typeof prompt !== 'object') return
        const identifier = String(prompt.identifier ?? prompt.id ?? prompt.name ?? `entry-${index}`)
        if (seen.has(identifier)) return
        seen.add(identifier)
        entries.push({
          identifier,
          name: typeof prompt.name === 'string' ? prompt.name : '',
          enabled: prompt.enabled !== false,
          text: promptTextOf(prompt),
        })
      })
      return entries
    }

    /**
     * 给条目取一个可读标题：优先预设里的 name；没有 name 就用正文开头；
     * 最后才退回 identifier（酒馆预设里经常是一串 UUID）。
     * @param {any} entry
     */
    function entryTitle(entry) {
      const name = typeof entry?.name === 'string' ? entry.name.trim() : ''
      if (name) return name
      const text = typeof entry?.text === 'string' ? entry.text.replace(/\s+/g, ' ').trim() : ''
      if (text) return text.length > 28 ? text.slice(0, 28) + '…' : text
      return String(entry?.identifier ?? '')
    }

    /** @param {string} text @param {string} charName @param {string} userName */
    function expandMacros(text, charName, userName) {
      if (typeof text !== 'string' || !text) return ''
      return text
        .replace(/\{\{\s*(?:char|character)\s*\}\}/gi, charName)
        .replace(/\{\{\s*user\s*\}\}/gi, userName)
    }

    /** @param {any} draft @param {any[]} entries */
    function composePreview(draft, entries) {
      const character = draft.characters.find((item) => item.id === draft.activeCharacter) ?? null
      const charName = character?.name ?? ''
      const parts = []
      if (character?.prompt?.trim()) parts.push(expandMacros(character.prompt, charName, draft.userName).trim())
      const disabled = new Set(draft.disabledEntries)
      for (const entry of entries) {
        if (!entry.enabled || disabled.has(entry.identifier)) continue
        const text = expandMacros(entry.text, charName, draft.userName).trim()
        if (text) parts.push(text)
      }
      let prompt = parts.filter(Boolean).join('\n\n')
      if (draft.maxPromptChars > 0 && prompt.length > draft.maxPromptChars) prompt = prompt.slice(0, draft.maxPromptChars)
      return prompt
    }

    /** @param {string} raw */
    function parsePresetJson(raw) {
      if (typeof raw !== 'string' || !raw.trim()) return { preset: null, error: null }
      try {
        return { preset: JSON.parse(raw), error: null }
      } catch (error) {
        return { preset: null, error: '预设 JSON 解析失败：' + String(error && error.message ? error.message : error) }
      }
    }

    /**
     * 从预设里移除一条：同时删 `prompts[]` 与所有 `prompt_order` 组里的对应项。
     * @param {any} preset
     * @param {string} identifier
     * @returns {any | null} 新预设对象；输入不是对象时返回 null
     */
    function removeEntryFromPreset(preset, identifier) {
      if (!preset || typeof preset !== 'object') return null
      const next = { ...preset }
      if (Array.isArray(preset.prompts)) {
        next.prompts = preset.prompts.filter((prompt) => {
          const id = prompt?.identifier ?? prompt?.id ?? prompt?.name
          return String(id) !== String(identifier)
        })
      }
      if (Array.isArray(preset.prompt_order)) {
        next.prompt_order = preset.prompt_order.map((group) => {
          if (!group || typeof group !== 'object' || !Array.isArray(group.order)) return group
          return { ...group, order: group.order.filter((item) => String(item?.identifier) !== String(identifier)) }
        })
      }
      return next
    }

    /** @param {any} form */
    function useFormSnapshot(form) {
      const [snapshot, setSnapshot] = React.useState(() => form.getSnapshot())
      React.useEffect(() => {
        setSnapshot(form.getSnapshot())
        return form.subscribe(() => setSnapshot(form.getSnapshot()))
      }, [form])
      return snapshot
    }

    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: '14px' },
      section: { display: 'flex', flexDirection: 'column', gap: '8px' },
      label: { fontSize: '12px', fontWeight: 600, opacity: 0.72 },
      hint: { fontSize: '11px', opacity: 0.6 },
      row: { display: 'flex', gap: '8px', alignItems: 'center' },
      input: {
        flex: 1,
        minWidth: 0,
        padding: '7px 9px',
        borderRadius: '7px',
        border: '1px solid var(--dsw-alias-border-1, rgba(127,127,127,.35))',
        background: 'var(--dsw-alias-bg-2, transparent)',
        color: 'inherit',
        font: 'inherit',
      },
      textarea: {
        width: '100%',
        padding: '8px 10px',
        borderRadius: '7px',
        border: '1px solid var(--dsw-alias-border-1, rgba(127,127,127,.35))',
        background: 'var(--dsw-alias-bg-2, transparent)',
        color: 'inherit',
        font: 'inherit',
        resize: 'vertical',
        boxSizing: 'border-box',
      },
      button: {
        padding: '6px 12px',
        borderRadius: '7px',
        border: '1px solid var(--dsw-alias-border-1, rgba(127,127,127,.35))',
        background: 'var(--dsw-alias-bg-2, transparent)',
        color: 'inherit',
        font: 'inherit',
        cursor: 'pointer',
      },
      primary: {
        padding: '7px 16px',
        borderRadius: '7px',
        border: 'none',
        background: 'var(--dsw-alias-brand-1, #2f6fed)',
        color: '#fff',
        font: 'inherit',
        cursor: 'pointer',
      },
      card: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '10px',
        borderRadius: '9px',
        border: '1px solid var(--dsw-alias-border-1, rgba(127,127,127,.25))',
      },
      entry: { display: 'flex', gap: '8px', alignItems: 'flex-start', padding: '3px 0' },
      entryText: { fontSize: '12px', opacity: 0.75, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
      pre: {
        margin: 0,
        padding: '10px',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-3, rgba(127,127,127,.12))',
        fontSize: '12px',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        maxHeight: '280px',
        overflow: 'auto',
      },
      status: { fontSize: '12px', opacity: 0.72 },
      pill: {
        padding: '4px 10px',
        borderRadius: '999px',
        border: '1px solid #a9c8ef',
        background: '#eaf3ff',
        color: '#1e5aa8',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      pillActive: {
        padding: '4px 10px',
        borderRadius: '999px',
        border: '1px solid #2f6fed',
        background: '#2f6fed',
        color: '#fff',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      panel: {
        position: 'fixed',
        right: '18px',
        bottom: '96px',
        width: '360px',
        maxWidth: 'calc(100vw - 36px)',
        maxHeight: '60vh',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: '12px',
        border: '1px solid #a9c8ef',
        background: '#eaf3ff',
        color: '#1f2d3f',
        boxShadow: '0 14px 36px rgba(31, 78, 150, .18)',
        overflow: 'hidden',
        zIndex: 90,
      },
      panelHeader: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '10px 12px',
        borderBottom: '1px solid #c3d9f5',
        background: '#dcecff',
        fontSize: '13px',
        fontWeight: 600,
      },
      panelBody: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '10px 12px',
        overflowY: 'auto',
      },
      panelRow: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      panelLabel: { fontSize: '11px', fontWeight: 600, color: '#3b5b82' },
      panelSelect: {
        flex: 1,
        minWidth: 0,
        padding: '5px 7px',
        borderRadius: '7px',
        border: '1px solid #a9c8ef',
        background: '#ffffff',
        color: '#1f2d3f',
        font: 'inherit',
        fontSize: '12px',
      },
      panelList: { display: 'flex', flexDirection: 'column', gap: '2px' },
      switchRow: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: '8px',
        padding: '4px 0',
        cursor: 'pointer',
        flex: 1,
        minWidth: 0,
      },
      entryRow: { display: 'flex', alignItems: 'flex-start', gap: '6px' },
      deleteButton: {
        flex: 'none',
        padding: '2px 7px',
        marginTop: '2px',
        borderRadius: '6px',
        border: '1px solid #a9c8ef',
        background: 'rgba(255,255,255,.65)',
        color: '#a13c3c',
        font: 'inherit',
        fontSize: '11px',
        lineHeight: '16px',
        cursor: 'pointer',
      },
      switchPreview: {
        fontSize: '11px',
        opacity: 0.68,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        maxWidth: '300px',
      },
      ghostButton: {
        padding: '2px 8px',
        borderRadius: '6px',
        border: '1px solid #a9c8ef',
        background: 'rgba(255,255,255,.65)',
        color: '#1f2d3f',
        font: 'inherit',
        fontSize: '11px',
        cursor: 'pointer',
      },
      iconButton: {
        border: 'none',
        background: 'transparent',
        color: '#1f2d3f',
        cursor: 'pointer',
        fontSize: '13px',
        lineHeight: '18px',
        padding: '2px 4px',
      },
      panelHint: { fontSize: '11px', color: '#3b5b82', lineHeight: '16px' },
      spacer: { flex: 1 },
    }

    /** @param {any} props */
    function TavernConfigPage(props) {
      const form = props.form
      const snapshot = useFormSnapshot(form)
      const [draft, setDraft] = React.useState(() => normalize(snapshot.value))
      const lastValue = React.useRef(snapshot.value)
      const [status, setStatus] = React.useState('')
      const [showPreview, setShowPreview] = React.useState(false)

      React.useEffect(() => {
        if (snapshot.value !== lastValue.current) {
          lastValue.current = snapshot.value
          setDraft(normalize(snapshot.value))
        }
      }, [snapshot.value])

      const update = (patch) => setDraft((current) => ({ ...current, ...patch }))
      const fileInput = React.useRef(null)
      const importPresetFile = (event) => {
        const file = event?.target?.files?.[0]
        if (!file) return
        const reader = new FileReader()
        reader.onload = () => {
          if (typeof reader.result !== 'string') return
          const check = parsePresetJson(reader.result)
          if (check.error) {
            setStatus('导入失败：这个文件不是合法的预设 JSON，已保持原内容')
            return
          }
          update({
            presetJson: reader.result,
            presetName: draft.presetName || String(file.name).replace(/\.json$/i, ''),
          })
          setStatus(`已导入 ${file.name}，记得点保存`)
        }
        reader.readAsText(file)
        event.target.value = ''
      }
      const parseState = React.useMemo(() => parsePresetJson(draft.presetJson), [draft.presetJson])
      const presetEntries = React.useMemo(() => orderedEntries(parseState.preset), [parseState])
      const preview = React.useMemo(() => composePreview(draft, presetEntries), [draft, presetEntries])

      const save = async () => {
        // 先校验，防止把半截/损坏的 JSON 存进去（存进去后面板就一条都列不出来）。
        if (draft.presetJson.trim()) {
          const check = parsePresetJson(draft.presetJson)
          if (check.error) {
            setStatus('没有保存：预设 JSON 解析失败，请重新导入或粘贴完整文件')
            return
          }
        }
        setStatus('保存中…')
        try {
          const ok = await form.mutate([
            { op: 'set', path: ['userName'], value: draft.userName },
            { op: 'set', path: ['activeCharacter'], value: draft.activeCharacter },
            { op: 'set', path: ['characters'], value: draft.characters },
            { op: 'set', path: ['presetName'], value: draft.presetName },
            { op: 'set', path: ['presetJson'], value: draft.presetJson },
            { op: 'set', path: ['extraPrompt'], value: draft.extraPrompt },
            { op: 'set', path: ['disabledEntries'], value: draft.disabledEntries },
            { op: 'set', path: ['maxPromptChars'], value: Number(draft.maxPromptChars) || 0 },
          ])
          setStatus(ok ? '已保存，下一步对话生效' : '保存失败：配置可能已被别处修改，请重试')
        } catch (error) {
          setStatus('保存失败：' + String(error && error.message ? error.message : error))
        }
      }

      const addCharacter = () => {
        const index = draft.characters.length + 1
        update({
          characters: [...draft.characters, { id: `character-${index}`, name: `角色 ${index}`, prompt: '' }],
        })
      }
      const patchCharacter = (index, patch) => {
        update({
          characters: draft.characters.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
        })
      }
      const removeCharacter = (index) => {
        const removed = draft.characters[index]
        update({
          characters: draft.characters.filter((_item, itemIndex) => itemIndex !== index),
          activeCharacter: draft.activeCharacter === removed?.id ? '' : draft.activeCharacter,
        })
      }

      const disabledSet = new Set(draft.disabledEntries)
      const toggleEntry = (entry) => {
        const next = new Set(disabledSet)
        if (next.has(entry.identifier)) next.delete(entry.identifier)
        else next.add(entry.identifier)
        update({ disabledEntries: [...next] })
      }

      if (snapshot.status === 'unavailable') {
        return h('p', { style: styles.hint }, '宿主没有提供这个插件的配置命名空间（插件可能未启用）。')
      }

      return h(
        'div',
        { style: styles.root },
        h(
          'div',
          { style: styles.section },
          h('div', { style: styles.label }, '角色'),
          h(
            'div',
            { style: styles.hint },
            '角色 id 用于关联当前角色；{{char}} 会替换成角色名，{{user}} 替换成下面的用户名。',
          ),
          draft.characters.map((character, index) =>
            h(
              'div',
              { key: index, style: styles.card },
              h(
                'div',
                { style: styles.row },
                h('input', {
                  style: styles.input,
                  value: character.id,
                  placeholder: 'id（小写字母/数字/连字符）',
                  onChange: (event) => patchCharacter(index, { id: event.target.value }),
                }),
                h('input', {
                  style: styles.input,
                  value: character.name,
                  placeholder: '角色名',
                  onChange: (event) => patchCharacter(index, { name: event.target.value }),
                }),
                h(
                  'button',
                  { style: styles.button, onClick: () => removeCharacter(index), type: 'button' },
                  '删除',
                ),
              ),
              h('textarea', {
                style: { ...styles.textarea, minHeight: '64px' },
                rows: 3,
                value: character.prompt,
                placeholder: '人设提示词',
                onChange: (event) => patchCharacter(index, { prompt: event.target.value }),
              }),
            ),
          ),
          h('button', { style: styles.button, onClick: addCharacter, type: 'button' }, '＋ 添加角色'),
          h(
            'div',
            { style: styles.row },
            h('span', { style: styles.label }, '当前角色'),
            h(
              'select',
              {
                style: styles.input,
                value: draft.activeCharacter,
                onChange: (event) => update({ activeCharacter: event.target.value }),
              },
              h('option', { value: '' }, '（不用角色，只用预设）'),
              draft.characters.map((character) =>
                h('option', { key: character.id, value: character.id }, `${character.name || character.id}（${character.id}）`),
              ),
            ),
            h('span', { style: styles.label }, '用户名'),
            h('input', {
              style: { ...styles.input, maxWidth: '160px' },
              value: draft.userName,
              onChange: (event) => update({ userName: event.target.value }),
            }),
          ),
        ),
        h(
          'div',
          { style: styles.section },
          h('div', { style: styles.label }, 'SillyTavern 预设'),
          h(
            'div',
            { style: styles.hint },
            '把酒馆里导出的 chat completion 预设 JSON 整段粘贴进来。只读取 prompts 与 prompt_order；采样器、注入深度、正则、世界书都不使用。',
          ),
          h('textarea', {
            style: { ...styles.textarea, minHeight: '180px', fontFamily: 'monospace', fontSize: '12px' },
            rows: 12,
            value: draft.presetJson,
            placeholder: '{ "prompts": [...], "prompt_order": [...] }',
            onChange: (event) => update({ presetJson: event.target.value }),
          }),
          h(
            'div',
            { style: styles.row },
            h('input', {
              style: { ...styles.input, maxWidth: '240px' },
              value: draft.presetName,
              placeholder: '预设名称（仅用于识别）',
              onChange: (event) => update({ presetName: event.target.value }),
            }),
            h('span', { style: styles.label }, '提示词上限'),
            h('input', {
              style: { ...styles.input, maxWidth: '130px' },
              type: 'number',
              min: 0,
              value: String(draft.maxPromptChars),
              onChange: (event) => update({ maxPromptChars: Number(event.target.value) || 0 }),
            }),
            h('button', { style: styles.button, type: 'button', onClick: () => setShowPreview((value) => !value) }, showPreview ? '收起预览' : '预览系统提示词'),
            h('input', {
              ref: fileInput,
              type: 'file',
              accept: 'application/json,.json',
              style: { display: 'none' },
              onChange: importPresetFile,
            }),
            h(
              'button',
              { style: styles.button, type: 'button', onClick: () => fileInput.current?.click() },
              '从文件导入预设…',
            ),
          ),
          parseState.error ? h('div', { style: styles.status }, parseState.error) : null,
        ),
        h(
          'div',
          { style: styles.section },
          h('div', { style: styles.label }, '小偏好'),
          h(
            'div',
            { style: styles.hint },
            '写在这里的内容会追加到系统提示词末尾（适合写“多写环境描写”“别用破折号”这类临时要求）。',
          ),
          h('textarea', {
            style: { ...styles.textarea, minHeight: '72px' },
            rows: 3,
            value: draft.extraPrompt,
            placeholder: '例如：每段不超过 300 字，多用短句，少用比喻。',
            onChange: (event) => update({ extraPrompt: event.target.value }),
          }),
        ),
        h(
          'div',
          { style: styles.section },
          h('div', { style: styles.label }, '条目开关'),
          h('div', { style: styles.hint }, '勾选 = 这条进入系统提示词。被预设本身关掉的条目会灰显。'),
          presetEntries.length === 0
            ? h('div', { style: styles.hint }, '（粘贴可解析的预设后，这里会列出条目）')
            : presetEntries.map((entry) => {
                const checked = entry.enabled && !disabledSet.has(entry.identifier)
                return h(
                  'label',
                  { key: entry.identifier, style: styles.entry },
                  h('input', {
                    type: 'checkbox',
                    checked,
                    disabled: !entry.enabled,
                    onChange: () => toggleEntry(entry),
                  }),
                  h(
                    'span',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } },
                    h('span', { style: { fontSize: '12px', fontWeight: 600 } }, entryTitle(entry) + (entry.enabled ? '' : '（预设中关闭）')),
                    h('span', { style: styles.entryText }, entry.text.slice(0, 160)),
                  ),
                )
              }),
        ),
        showPreview
          ? h(
              'div',
              { style: styles.section },
              h('div', { style: styles.label }, '系统提示词预览（共 ' + preview.prompt.length + ' 字符）'),
              h('pre', { style: styles.pre }, preview.prompt || '（空：没有角色人设，也没有勾选条目）'),
            )
          : null,
        h(
          'div',
          { style: styles.row },
          h('button', { style: styles.primary, type: 'button', onClick: save, disabled: !snapshot.writable }, '保存'),
          h(
            'button',
            {
              type: 'button',
              style: styles.button,
              onClick: () => setDraft(normalize(snapshot.value)),
            },
            '放弃改动',
          ),
          h('span', { style: styles.status }, status),
          snapshot.writable ? null : h('span', { style: styles.status }, '当前配置层是只读的'),
        ),
      )
    }

    /**
     * 输入栏右侧的「预设」按钮 + 浮窗：分条列出预设条目，点一下即时开关。
     * 配置是全局的（一份角色/预设/开关），所以这里直接写 settings 表单，不经过保存按钮。
     * @param {any} props
     */
    function TavernQuickPanel(props) {
      const { form, useSessions, sessionId } = props
      const snapshot = useFormSnapshot(form)
      const value = normalize(snapshot.value)
      const presetState = React.useMemo(() => parsePresetJson(value.presetJson), [value.presetJson])
      const entries = React.useMemo(() => orderedEntries(presetState.preset), [presetState])
      const [open, setOpen] = React.useState(false)
      const [disabled, setDisabled] = React.useState(value.disabledEntries)
      const [status, setStatus] = React.useState('')
      const [lastDeleted, setLastDeleted] = React.useState(null)
      const [extra, setExtra] = React.useState(value.extraPrompt)

      React.useEffect(() => {
        setDisabled(value.disabledEntries)
        setExtra(value.extraPrompt)
      }, [snapshot.value])

      // 会话列表里的 preset 投影：已知不是酒馆会话就不显示；读不到时按未知处理，仍然显示。
      const presetId =
        typeof useSessions === 'function' && typeof sessionId === 'string'
          ? useSessions((state) => state?.byId?.[sessionId]?.projectionValues?.agentPreset)
          : undefined
      if (presetId !== undefined && presetId !== null && presetId !== 'tavern') return null

      const disabledSet = new Set(disabled)
      const enabledEntries = entries.filter((entry) => entry.enabled)
      const enabledCount = enabledEntries.filter((entry) => !disabledSet.has(entry.identifier)).length

      const writeDisabled = async (next) => {
        setDisabled(next)
        setStatus('')
        const accepted = await form.set('disabledEntries', next)
        if (!accepted) {
          setDisabled(value.disabledEntries)
          setStatus('保存失败，请重试')
        }
      }
      const toggleEntry = (entry) => {
        const next = new Set(disabled)
        if (next.has(entry.identifier)) next.delete(entry.identifier)
        else next.add(entry.identifier)
        writeDisabled([...next])
      }
      const switchCharacter = async (id) => {
        const accepted = await form.set('activeCharacter', id)
        if (!accepted) setStatus('切换角色失败，请重试')
      }

      /** 小偏好：失焦时写回，不打断聊天。 */
      const saveExtra = async () => {
        if (extra === value.extraPrompt) return
        const accepted = await form.set('extraPrompt', extra)
        if (!accepted) setStatus('小偏好保存失败，请重试')
      }

      /**
       * 从预设里删掉一条；保留上一份预设以便“撤销”。
       * @param {any} entry
       */
      const deleteEntry = async (entry) => {
        const parsed = parsePresetJson(value.presetJson)
        const nextPreset = removeEntryFromPreset(parsed.preset, entry.identifier)
        if (!nextPreset) {
          setStatus('删除失败：预设 JSON 无法解析')
          return
        }
        const nextJson = JSON.stringify(nextPreset, null, 2)
        const nextDisabled = value.disabledEntries.filter((id) => id !== entry.identifier)
        const accepted = await form.mutate([
          { op: 'set', path: ['presetJson'], value: nextJson },
          { op: 'set', path: ['disabledEntries'], value: nextDisabled },
        ])
        if (!accepted) {
          setStatus('删除失败，请重试')
          return
        }
        setLastDeleted({
          identifier: entry.identifier,
          label: entryTitle(entry),
          presetJson: value.presetJson,
          disabledEntries: value.disabledEntries,
        })
        setStatus(`已删除 ${entryTitle(entry)}`)
      }

      const undoDelete = async () => {
        if (!lastDeleted) return
        const accepted = await form.mutate([
          { op: 'set', path: ['presetJson'], value: lastDeleted.presetJson },
          { op: 'set', path: ['disabledEntries'], value: lastDeleted.disabledEntries },
        ])
        if (!accepted) {
          setStatus('撤销失败，请重试')
          return
        }
        setStatus(`已恢复 ${lastDeleted.label ?? lastDeleted.identifier}`)
        setLastDeleted(null)
      }

      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            type: 'button',
            style: open ? styles.pillActive : styles.pill,
            onClick: () => setOpen((current) => !current),
            title: '酒馆预设：实时开关条目',
          },
          entries.length > 0 ? `预设 ${enabledCount}/${entries.length}` : '酒馆预设',
        ),
        open
          ? h(
              'div',
              { style: styles.panel },
              h(
                'div',
                { style: styles.panelHeader },
                h('span', null, '酒馆预设'),
                h('span', { style: styles.spacer }),
                h('button', {
                  type: 'button',
                  style: styles.iconButton,
                  'aria-label': '关闭',
                  onClick: () => setOpen(false),
                }, '✕'),
              ),
              h(
                'div',
                { style: styles.panelBody },
                h(
                  'div',
                  { style: styles.panelRow },
                  h('span', { style: styles.panelLabel }, '角色'),
                  h(
                    'select',
                    {
                      style: styles.panelSelect,
                      value: value.activeCharacter,
                      onChange: (event) => switchCharacter(event.target.value),
                    },
                    h('option', { value: '' }, '（无角色）'),
                    value.characters.map((character) =>
                      h('option', { key: character.id, value: character.id }, character.name || character.id),
                    ),
                  ),
                ),
                h(
                  'div',
                  { style: styles.panelRow },
                  h('span', { style: styles.panelLabel }, value.presetName || '预设'),
                  h('span', { style: styles.spacer }),
                  h('button', { type: 'button', style: styles.ghostButton, onClick: () => writeDisabled([]) }, '全部开'),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: styles.ghostButton,
                      onClick: () => writeDisabled(enabledEntries.map((entry) => entry.identifier)),
                    },
                    '全部关',
                  ),
                ),
                entries.length === 0
                  ? h(
                      'div',
                      { style: styles.panelHint },
                      presetState.error
                        ? `预设 JSON 无法解析（${presetState.error}）。打开侧栏「插件」→ dsh-tavern-lite → 配置 → 从文件导入预设，重新导入完整 JSON。`
                        : '还没有预设。打开侧栏「插件」→ dsh-tavern-lite → 配置，粘贴酒馆预设 JSON 后保存。',
                    )
                  : h(
                      'div',
                      { style: styles.panelList },
                      entries.map((entry) => {
                        const checked = entry.enabled && !disabledSet.has(entry.identifier)
                        return h(
                          'div',
                          { key: entry.identifier, style: styles.entryRow },
                          h(
                            'label',
                            { style: styles.switchRow },
                            h('input', {
                              type: 'checkbox',
                              checked,
                              disabled: !entry.enabled,
                              style: { accentColor: '#2f6fed', marginTop: '3px' },
                              onChange: () => toggleEntry(entry),
                            }),
                            h(
                              'span',
                              { style: { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 } },
                              h('span', { style: { fontSize: '12px', fontWeight: 600 } }, entryTitle(entry)),
                              h(
                                'span',
                                { style: styles.switchPreview },
                                entry.text.replace(/\s+/g, ' ').slice(0, 90) || '（空条目）',
                              ),
                            ),
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              style: styles.deleteButton,
                              title: '从预设里删除这一条（可撤销）',
                              'aria-label': `删除 ${entryTitle(entry)}`,
                              onClick: () => deleteEntry(entry),
                            },
                            '删',
                          ),
                        )
                      }),
                    ),
                lastDeleted
                  ? h(
                      'div',
                      { style: styles.panelRow },
                      h('span', { style: styles.panelHint }, `已删除 ${lastDeleted.label ?? lastDeleted.identifier}`),
                      h('button', { type: 'button', style: styles.ghostButton, onClick: undoDelete }, '撤销'),
                    )
                  : null,
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                  h('div', { style: styles.panelLabel }, '小偏好（追加到提示词末尾）'),
                  h('textarea', {
                    style: { ...styles.textarea, minHeight: '52px', fontSize: '12px' },
                    rows: 2,
                    value: extra,
                    placeholder: '例如：多写点环境描写，少用比喻。写完点一下别处自动保存。',
                    onChange: (event) => setExtra(event.target.value),
                    onBlur: () => {
                      void saveExtra()
                    },
                  }),
                ),
                status ? h('div', { style: styles.panelHint }, status) : null,
                h('div', { style: styles.panelHint }, '改动即时生效，下一条消息使用新设置；开关对所有酒馆会话生效。'),
              ),
            )
          : null,
      )
    }

    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        const form = ctx.configForms.get(NAMESPACE)
        ctx.effect(
          () =>
            ctx.configForms.whileServed([NAMESPACE], () =>
              ctx.slots.inject('plugins.bundle.config', () =>
                ctx.slots.register(
                  {
                    name: 'plugins.bundle.config',
                    key: PACKAGE_NAME,
                    order: 0,
                  },
                  (props) => h(TavernConfigPage, { ...props, form }),
                ),
              ),
            ),
          'tavern-lite.config-page()',
        )
        ctx.effect(
          () =>
            ctx.slots.inject('conversation.input.right', () =>
              ctx.slots.register(
                {
                  name: 'conversation.input.right',
                  id: 'tavern-lite-preset',
                  order: 20,
                },
                (props) => h(TavernQuickPanel, { ...props, form }),
              ),
            ),
          'tavern-lite.quick-panel()',
        )
      },
    }
  },
})
