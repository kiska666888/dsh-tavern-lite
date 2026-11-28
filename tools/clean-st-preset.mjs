/**
 * 把 SillyTavern 预设清洗成「DSH 酒馆 Lite」能好好使用的形状。
 *
 * 处理内容：
 *  - 去掉 {{// 注释 }}（作者备注，模型不需要看）
 *  - 把 <<<|catgodml|registerPart:part:desc>>> 换成一句可读的中文格式要求
 *  - 去掉其它 <<<|catgodml|...>>> 标记、{{trim}}、<|sep|>、<|merge|>
 *  - 删除空条目（酒馆的 World Info / Persona Description / Chat History 等占位条目）
 *  - 删除 <{{char}}> / </{{char}}> 这类角色卡占位
 *  - prompt_order 收敛成单一分组，顺序保持不变
 *
 * 用法：
 *   node tools/clean-st-preset.mjs <输入.json> [输出.json]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const input = process.argv[2]
const output = process.argv[3] ?? input.replace(/\.json$/i, '') + '.dsh.json'
if (!input) {
  console.error('用法: node tools/clean-st-preset.mjs <输入.json> [输出.json]')
  process.exit(1)
}

const PART_TEXT = {
  game_content: '请把完整的互动小说剧情正文写在 <game></game> 标签内。',
  summary: '请把剧情总结写在 <summary></summary> 标签内。',
  comment: '请把给用户的留言写在 <comment></comment> 标签内。',
  options: '请把行动选项写在 <options><option>…</option></options> 标签内。',
  extra: '请把世界规则要求的其它额外内容写出来。',
  deepthink: '',
}

/** 去掉 {{// ... }} 注释，允许注释里再出现 {{user}} 这类嵌套宏。 */
function stripComments(input) {
  let out = ''
  let index = 0
  while (index < input.length) {
    const start = input.indexOf('{{//', index)
    if (start === -1) {
      out += input.slice(index)
      break
    }
    out += input.slice(index, start)
    let depth = 0
    let cursor = start
    while (cursor < input.length) {
      if (input.startsWith('{{', cursor)) {
        depth += 1
        cursor += 2
        continue
      }
      if (input.startsWith('}}', cursor)) {
        depth -= 1
        cursor += 2
        if (depth === 0) break
        continue
      }
      cursor += 1
    }
    index = cursor
  }
  return out
}

/** @param {string} raw */
function cleanContent(raw) {
  if (typeof raw !== 'string') return ''
  let text = stripComments(raw)

  // catgodml 的 registerPart 标记 → 可读要求
  text = text.replace(/<<<\|catgodml\|registerPart:([a-zA-Z_]+):([\s\S]*?)>>>/g, (_all, part, desc) => {
    const mapped = PART_TEXT[part]
    if (mapped !== undefined) return mapped
    return String(desc ?? '').trim()
  })
  // 其它 catgodml 标记整个去掉
  text = text.replace(/<<<\|catgodml\|[^>]*>>>/g, '')

  // 酒馆宏 / 扩展标记里我们没法执行的
  text = text
    .replace(/\{\{\s*trim\s*\}\}/gi, '')
    .replace(/\{\{\s*lastUserMessage\s*\}\}/gi, '')
    .replace(/\{\{\s*newline\s*\}\}/gi, '\n')
    .replace(/<\|[^>]*\|>/g, '')
    .replace(/<\/?run_tool_replacement>/g, '')
    // DSH 的酒馆会话没有工具，把“用 reply 工具回复”改成直接回复
    .replace(/小猫之神会使用\s*reply\s*工具回复[，,]?/g, '小猫之神会直接输出回复，')
    .replace(/本喵给他们的聊天偷偷加个\s*`?soliumbra_reply`?\s*工具，然后在\s*content\s*里面先用/g, '本喵直接接管这个聊天，回复的时候先用')
    .replace(/使用\s*reply\s*工具/g, '直接输出')
    .replace(/`?soliumbra_reply`?\s*工具/g, '回复')

  // 收尾：压缩多余空行
  text = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return text
}

/** @param {any} prompt */
function shouldDrop(prompt) {
  if (!prompt || typeof prompt !== 'object') return true
  const name = String(prompt.name ?? '')
  // 作者备注 / 版本信息 / ST 专用聊天格式占位 / 角色卡占位
  if (['char', '/char', '用户角色', '别关', '【别关】', '长思考', '【勿删】版本信息', 'SPreset配置'].includes(name)) return true
  const content = String(prompt.content ?? '')
  if (/^<\/?\{\{\s*(?:char|user)\s*\}\}>$/.test(content.trim())) return true
  return false
}

const preset = JSON.parse(readFileSync(input, 'utf8'))
const prompts = Array.isArray(preset.prompts) ? preset.prompts : []
const groups = Array.isArray(preset.prompt_order) ? preset.prompt_order : []
const preferred = groups.find((group) => String(group?.character_id) === '100001') ?? groups[groups.length - 1]
const order = Array.isArray(preferred?.order) ? preferred.order : []

/** @type {Map<string, any>} */
const byId = new Map()
for (const prompt of prompts) {
  if (shouldDrop(prompt)) continue
  const identifier = String(prompt.identifier ?? prompt.id ?? prompt.name ?? '')
  if (!identifier || byId.has(identifier)) continue
  const content = cleanContent(prompt.content)
  if (!content) continue
  byId.set(identifier, {
    identifier,
    name: typeof prompt.name === 'string' ? prompt.name : '',
    content,
    enabled: prompt.enabled !== false,
  })
}

// 按原 prompt_order 排；order 里没有的条目补在末尾
const used = new Set()
/** @type {{ identifier: string, enabled: boolean }[]} */
const newOrder = []
for (const item of order) {
  const identifier = typeof item?.identifier === 'string' ? item.identifier : ''
  if (!identifier || used.has(identifier) || !byId.has(identifier)) continue
  used.add(identifier)
  const entry = byId.get(identifier)
  entry.enabled = entry.enabled && item.enabled !== false
  newOrder.push({ identifier, enabled: entry.enabled })
}
for (const [identifier, entry] of byId) {
  if (used.has(identifier)) continue
  used.add(identifier)
  newOrder.push({ identifier, enabled: entry.enabled })
}

const cleanedPrompts = newOrder.map(({ identifier, enabled }) => {
  const entry = byId.get(identifier)
  return {
    identifier,
    name: entry.name,
    enabled,
    content: entry.content,
    role: 'system',
    system_prompt: true,
    injection_position: 0,
    injection_depth: 4,
    injection_order: 100,
    marker: false,
    forbid_overrides: false,
  }
})

const result = {
  ...preset,
  prompts: cleanedPrompts,
  prompt_order: [{ character_id: 100001, order: newOrder }],
}
// 这些字段在 DSH 里没有意义，保留会让文件显得混乱
delete result.extensions

// --all-enabled：把所有条目的 enabled 都置为 true，插件浮窗里就不会有灰掉的条目。
const allEnabled = process.argv.includes('--all-enabled')
if (allEnabled) {
  for (const prompt of result.prompts) prompt.enabled = true
  for (const item of result.prompt_order[0].order) item.enabled = true
}

writeFileSync(output, JSON.stringify(result, null, 2), 'utf8')

const enabledCount = cleanedPrompts.filter((prompt) => prompt.enabled).length
console.log(`输入条目 ${prompts.length}，保留 ${cleanedPrompts.length}，启用 ${enabledCount}`)
console.log(`输出：${output}`)
for (const prompt of cleanedPrompts) {
  console.log(`${prompt.enabled ? 'ON ' : 'off'} | ${prompt.name.slice(0, 30)} | ${prompt.content.replace(/\s+/g, ' ').slice(0, 50)}`)
}
