# dsh-tavern-lite

DSH 的「酒馆 Lite」第一步：**角色人设 + SillyTavern 预设载入（分条目开关）**，只做系统提示词，不挂任何工具。

它做了三件事：

1. **角色创建**：名字 + 人设提示词（`{{char}}` / `{{user}}` 宏会展开）。
2. **预设载入**：粘贴酒馆导出的 chat completion 预设 JSON，按 `prompt_order` 拼成系统提示词。
3. **分条目开关**：逐条勾选哪些条目进入提示词。

## 组成

| 文件 | 作用 |
|---|---|
| `index.js` | Host 插件：会话创建时判断是不是 `tavern` preset，是就注册一段 `complete: true` 的系统提示词段（整段接管）；文本每步同步求值，所以开关改了下一步就生效。 |
| `client.js` | Web 插件页里的配置页：角色编辑、预设粘贴、条目开关、提示词预览。 |
| `cordis.patch.yml` | 组合包 patch：插入 Host 插件行 + 一个空 `plugins: []` 的 `tavern` agent preset（无工具行）。 |
| `node_modules/` | 内置 `@deepseek-ai/schemastery` + `@deepseek-ai/cosmokit`，让第三方插件也能声明 Config 表单，不依赖 profile 的安装环境。 |
| `test/` | `node --test` 单元测试（预设解析、条目开关、宏展开、注册流程）。 |

## 安装（本地 link）

```powershell
# 安装（会自动写入 dependencies 与 dsh.profile.bundles）
& "<DSH>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "link:<本目录绝对路径>"

# 回滚
& "<DSH>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop remove dsh-tavern-lite
```

安装/改代码后**刷新页面（Ctrl+R）**；如果界面没变，再完全退出 DeepSeek Harness 重启（组合包 patch 在启动时读取）。

## 使用方法

### 一、一次性配置（建角色 + 载入预设）

1. 侧栏 **插件** → 已安装插件 **dsh-tavern-lite** → 配置区。
2. 添加角色：id（如 `su-ning`）、角色名、人设提示词（`{{char}}` / `{{user}}` 会自动替换）。
3. 选「当前角色」。
4. 酒馆预设：把 SillyTavern 导出的 chat completion 预设 JSON 整段粘进文本框，或点
   **从文件导入预设…** 选一个 `.json` 文件。
5. 在「条目开关」里勾掉不想要的条目（也可以先不碰，之后在浮窗里实时开关）。
6. 点 **保存**。右侧的「预览系统提示词」可以确认拼出来的内容。

### 二、开始角色扮演

新建会话 → 预设选择器选 **酒馆 Lite**（id `tavern`）→ 正常聊天。

### 三、会话中的浮窗（实时开关）

酒馆会话的输入框右侧会有一个 **「预设 N/M」** 小按钮：

- 点一下弹出浮窗，预设条目**逐条列出**，每条一个勾选框；
  条目标题自动取预设里的 `name`（例如「随机头部」「狐策~行动选项」），没有 `name`
  就用正文开头，最后才退回 identifier（UUID），不会满屏乱码；
- **点勾选框即时生效**，下一条消息就用新设置，不用保存、不用重开会话；
- 每条右边的 **「删」** 会把它从预设里彻底移除（同时清掉 `prompts` 与 `prompt_order` 里的记录），
  删错了可以点浮窗里的 **撤销** 恢复上一条；
- 浮窗顶部可切「角色」，还有 **全部开 / 全部关**；
- 浮窗底部有 **「小偏好」** 输入框：写成段的临时要求（例如「多写环境描写，少用破折号」），
  **失焦自动保存**，内容会追加到系统提示词最后；插件配置页里也有同一个输入框；
- 按钮上的 `N/M` = 当前启用条数 / 可启用条数。

> 小偏好支持 `{{char}}` / `{{user}}` 宏，改动下一条消息生效。
> 预设里 `enabled: false` 的条目在浮窗里是灰的（预设作者默认关闭），
> 想全部都能开关，可以用 `tools/clean-st-preset.mjs --all-enabled` 重新生成一份全开的 JSON。

> 配置与开关是**全局一份**（所有酒馆会话共用），和酒馆里切预设开关的行为一致。
> 非酒馆会话（编码会话）不会显示这个按钮，也不会被这些开关影响。

> 酒馆预设 JSON 从 SillyTavern 的「AI Response Configuration」里导出（带 `prompts` 与 `prompt_order` 的那个文件）。只需要这两个字段，其余字段会被忽略。

## 为什么可行（设计边界）

- DSH 的系统提示词是「注册表 + 数值 order + waterfall」。这个插件用 `complete: true` 的段整段接管提示词，所以能忠实按预设顺序拼接，代价是同时丢掉第一方身份与工具 guidance——对角色扮演来说正是想要的。
- 会话身份用 `agent.session.header.agentPreset === 'tavern'` 判断，只为酒馆会话注册，不影响编码会话。
- 文本 provider 必须同步；数据放在内存里的 volatile 配置引用上，设置页保存后 Cordis 会把新值提交进运行中的引用，所以下一步请求就生效（不重启）。
- 条目开关通过「返回空串」实现：`renderPrompt` 会丢掉空段，不需要动态注册/注销段。

## 已知限制（第一步的刻意取舍）

- **不实现**：采样器（DSH 只支持 temperature/max_tokens/stop/reasoningEffort，且预设里没有采样字段）、`injection_position/depth`（酒馆的深度注入）、user/assistant 角色条目、世界书、正则、swipe/回滚。这些是上一轮分析里的硬缺口。
- **条目顺序**只按 `prompt_order`（优先 `character_id=100001` 那组）拼接成一条 system；`prompts[]` 里没被 order 提到的条目追加在末尾。
- **缓存**：开关/角色变化会重写 system 节点 0，从第一个变化的 token 起 KV 缓存失效。稳定使用时不额外花钱；频繁切换会。
- 空 `plugins` 的 preset 没有会话压缩（compaction）。长对话需要后续把 `dsh-compaction-basic` 挂进 preset。
- 工作目录等 required 运行时上下文用「同名 context 遮蔽成空文本」去掉，属于未文档化的用法；若 DSH 升级改名，最多退化成提示词里多一段环境信息。

## 没有配置页时的兜底

如果插件页里没有出现配置区（例如 client 半侧没有加载），可以直接在
`~/.dsh/profiles/desktop/cordis.patch.yml` 追加覆盖行（YAML 里写配置）。字段与
Config 同名，`presetJson` 用 `|` 块标量：

```yaml
- id: dsh-tavern-lite
  name: dsh-tavern-lite
  config:
    userName: 旅人
    activeCharacter: su-ning
    characters:
      - id: su-ning
        name: 苏柠
        prompt: 你是{{char}}，正在和{{user}}聊天。
    presetName: 我的预设
    presetJson: |
      {"prompts":[{"identifier":"main","content":"...","enabled":true}],"prompt_order":[{"character_id":100001,"order":[{"identifier":"main","enabled":true}]}]}
    disabledEntries: []
    maxPromptChars: 0
```

改完保存，DSH 的 HMR 会重新组合；不行就重启。

## 清洗别的酒馆预设

酒馆预设里常见的作者注释 `{{// ... }}`、扩展标记 `<<<|catgodml|...>>>`、
ST 占位条目（World Info / Char Description / Chat History 等）在 DSH 里没有意义，
直接导入会让模型看到一堆乱码。用自带脚本先洗一遍：

```powershell
node tools/clean-st-preset.mjs "C:\path\preset.json" "C:\path\preset.dsh.json"
# 想让所有条目在浮窗里都能开关（没有灰掉的），加 --all-enabled：
node tools/clean-st-preset.mjs "C:\path\preset.json" "C:\path\preset.dsh.json" --all-enabled
```

它做这些事：

- 去掉 `{{// }}` 注释（支持注释里嵌套 `{{user}}`）；
- 把 `<<<|catgodml|registerPart:...>>>` 换成一句可读的格式要求，其它扩展标记删掉；
- 删掉空条目、角色卡占位、聊天历史占位、作者版本信息；
- 把 "使用 reply 工具回复" 之类的工具依赖改成直接回复；
- `prompt_order` 收敛成单一分组，顺序保持不变；条目的 `enabled` 开关保留。

清洗完在插件页 **从文件导入预设…** 选输出文件，保存即可；之后还能在浮窗里逐条调整。

## 自测

```powershell
cd <本目录>
node --check index.js
node --check client.js
node --test .\test\tavern-lite.test.mjs
```
