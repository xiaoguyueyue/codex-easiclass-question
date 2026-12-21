# Codex Easiclass Question

macOS ChatGPT.app 内 Codex 的简道云工单插件。支持我的问题、处理记录、我发起的、流程动态、截图和附件链接、反馈草稿、转交、打回、解决完成，以及关联或新建 Codex 会话。没有版本管理或发起修复功能。

## 从 Git URL 安装与更新

适用于安装在 `/Applications/ChatGPT.app`、包含 Codex CLI 和 Node 的客户端。需要 Git 和支持 MCP Apps 的 Codex。仓库已经包含编译产物，无须 npm、源码编译或修改应用包。

复制以下地址作为插件市场的 **来源**：

```text
https://github.com/xiaoguyueyue/codex-easiclass-question.git
```

1. 在 **Codex → 插件 → 添加 → 添加插件市场** 内，将地址粘贴到 **来源**。**Git 引用** 和 **稀疏路径** 均留空，使用默认分支。不要指定某次提交，否则不会跟踪新版。
2. 添加后，在 **Codex Easiclass Question** 市场搜索 **问题** 并安装。重新加载插件或重启客户端。侧栏入口由客户端控制，也可以在新会话中要求使用 `open_questions` 打开问题中心。
3. 后续在插件页刷新市场，按客户端提示更新。不要将同名本地目录和 Git 市场同时注册。若从本地版迁移，先卸载本地插件、移除本地市场，再添加 Git 市场；请备份下述数据目录。

命令行等价操作：

```sh
C=/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex
GIT_URL=https://github.com/xiaoguyueyue/codex-easiclass-question.git
"$C" plugin marketplace add "$GIT_URL"
"$C" plugin add codex-easiclass-question@codex-easiclass-question
# 检查更新并核对实际版本
"$C" plugin marketplace upgrade codex-easiclass-question
"$C" plugin list -m codex-easiclass-question --json
```

## 首次使用

**安装不附带业务账号、API 密钥或工单数据。** 需要组织管理员提供兼容的 HTTPS 网关、授权和字段映射，见 [示例配置](question.example.json) 和 [请求格式](questions/server/questions/gateway.ts)。示例域名、操作名和字段仅作演示，不是开放服务。不要将私有配置放入源码、Git、聊天或插件安装缓存。

```sh
dir="${CODEX_HOME:-$HOME/.codex}/plugins/data/codex-easiclass-question"
mkdir -p "$dir" && chmod 700 "$dir"
# 将管理员提供的私有配置复制到本机；路径按实际情况填写，不覆盖已有配置。
test -e "$dir/question.json" || install -m 600 /path/to/private/question.json "$dir/question.json"
```

- 配置后重新加载插件。首次进入必须手动输入简道云成员编号，成功同步后才可使用。切换成员可点侧栏底部身份，工单、草稿、会话关联分开保存。成员编号是筛选身份，不是密码；访问控制必须由网关执行。
- `questions.db` 在同一目录，含本地工单缓存和草稿。只在可信本机使用。MCP 进程存活期间，填写成员后每分钟尝试同步。提交、转交、打回和新建反馈会真实写入，需二次确认；超时先核对原单。
- 安装更新不会通过 Git 分发本机数据。卸载前可备份整个数据目录；需彻底清理时，请退出客户端后自行移走该目录。

## 问题会话

在左下角「设置」中切换成员、指定默认项目，修改会话自动上下文和首次会话内容。两项模板为所有成员共用，各限 4000 字；`{{serial}}` 会被替换为流水号。上下文随首次消息发送，不是系统指令。刷新按钮与同步时间在同一区域。

- 点击整行查看工单，点击流水号只复制。详情先读本地缓存，后台核对远程工单；核对通过前不允许转交、打回或提交。展开「流程动态」时再加载记录。
- 点击「选择项目」搜索本机项目或输入绝对路径。不选项目时使用插件的独立工作目录。
- 可选「预览内容」核对首条消息。插件对带有密码、测试账号、Token 等常见标签的内容做规则脱敏，不会修改原单或已经发送的历史消息，不能保证识别全部隐私信息。请先确认工单适合发送；如需手动编辑，可复制预览内容到原生新会话，编辑后自行发送并关联。
- **点击「开始分析」即提交首条消息**，不再弹窗确认。插件新建只读会话、关联工单，将提示词、上下文和工单描述加入本机 Codex 队列，并请求桌面端接管和打开会话。附件不会自动发送，跳转链接只含会话 ID。首轮使用 Codex 默认模型和按需审批，不修改项目的信任设置。
- 点击侧栏会话或「在 Codex 中打开」直接进入同一条原生会话，不会再次提交。工具审批、模型和权限设置、附件、追问和历史记录均由 Codex 原生页面提供。问题页不再模拟输入框或消息列表。可关联最近 500 条未归档主会话，取消关联不会删除会话。
- 需要支持 `thread/queue/add` 和 `codex://threads/` 链接的桌面版本。若未自动跳转或提示未确认入队，先点已关联会话核对消息与队列，避免重复发送。更新插件后请重新打开问题页。

## 开发与验证

[市场清单](.agents/plugins/marketplace.json) 指向 [可安装目录](plugins/questions)。修改 [源码](questions) 后请重新构建，将产物与插件版本一并提交到默认分支。测试使用 Node 24、Python 3、Chrome 和上述 macOS 客户端。

```sh
cd questions
npm ci
npm run build && npm run typecheck && npm test && npm run test:ui
node tests/session.mjs
node tests/conversation.mjs
python3 tests/probe.py
python3 tests/upgrade.py
```

会话测试在临时目录创建空会话，并通过新进程恢复核对配置，不发送请求给模型。会话交互测试使用真实 CLI、临时数据库和本地模拟模型，验证脱敏、自动关联、去重、跨进程接管队列和重开不重发；模拟系统打开链接，不会操作实际桌面窗口。Git 测试仅将 `.invalid` 地址映射到临时仓库，验证两个版本的安装和更新，不代表公网连通性测试。`tests/check.sh` 还会检查本机已安装副本，使用临时数据目录验证空成员状态。

[MIT 授权及原作者声明](LICENSE) · [Zod 许可证](plugins/questions/ZOD-LICENSE)
