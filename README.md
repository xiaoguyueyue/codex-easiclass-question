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
- 点击「选择项目」搜索本机目录或输入绝对路径，不选时使用独立工作目录。可选模型、推理强度和访问权限；默认只读，完全访问需在权限菜单内单独确认。客户端可能限制未信任项目的权限，插件不会更改信任设置。
- 使用左下角「+」可插入本机文本文件或预览首次发送内容。话筒按钮说明如何使用 Mac 系统听写，插件本身不录音。
- **点击上箭头「开始分析」或按 ⌘/Ctrl + Enter 会立即发送** 提问、配置的上下文和工单描述给当前 Codex 模型，不再跳转或二次确认。发送前请核对工单是否适合交给模型。附件不自动发送。
- 分析过程、回复和追问显示在问题右侧，支持停止、返回详情和重新进入。可关联最近 500 条非归档主会话。重开会话读取最近 15 轮中的文字，不展示内部推理、命令输出和附件。插件不会替你批准工具请求；需要原生审批、语音、附件或完整历史时，使用「在 Codex 中打开」。原生窗口已持有会话时可能无法从插件继续发送。
- 页面内的输入区是 MCP Apps 视图，并非嵌入原生组件。客户端外层可能仍展示自己的悬浮输入框，页面已留出底部空间。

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

会话测试在临时目录创建空会话，并通过新进程恢复核对配置，不发送请求给模型。会话交互测试使用本地模拟模型验证首轮、增量回复、追问、重开与停止。Git 测试仅将 `.invalid` 地址映射到临时仓库，验证两个版本的安装和更新，不代表公网连通性测试。`tests/check.sh` 还会检查本机已安装副本，使用临时数据目录验证空成员状态。

[MIT 授权及原作者声明](LICENSE) · [Zod 许可证](plugins/questions/ZOD-LICENSE)
