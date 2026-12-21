# Codex Easiclass Question

macOS ChatGPT.app 内 Codex 的简道云工单插件。支持我的问题、处理记录、我发起的、流程动态、截图和附件链接、反馈草稿、转交、打回、解决完成，以及关联或新建 Codex 会话。没有版本管理或发起修复功能。

## 从 Git URL 安装与更新

适用于安装在 `/Applications/ChatGPT.app`、包含 Codex CLI 和 Node 的客户端。需要 Git 和支持 MCP Apps 的 Codex。仓库已经包含编译产物，无须 npm、源码编译或修改应用包。

复制以下地址作为插件市场的 **来源**：

```text
https://github.com/xiaoguyueyue/codex-easiclass-question.git
```

1. 在 **Codex → 插件 → 添加 → 添加插件市场** 内，将地址粘贴到 **来源**。**Git 引用** 和 **稀疏路径** 均留空，使用默认分支。不要指定某次提交，否则不会跟踪新版。
2. 添加后，搜索 **Codex Easiclass Question** 并安装。重新加载插件或重启客户端。侧栏入口由客户端控制，也可以在新会话中要求使用 `open_questions` 打开问题中心。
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

在「会话设置」中修改默认项目、会话自动上下文及首次会话内容。模板为所有成员共用，每项上限 4000 字；`{{serial}}` 会被替换为流水号。上下文随首次消息预填，不是系统指令。

- 在问题详情编辑提问，选择项目目录（也可填写绝对路径）、访问权限、模型和推理强度。项目和模型取自本机 Codex。默认只读，完全访问需另行确认。客户端可能限制未信任项目的权限，插件不会更改项目的信任设置。
- 点击「开始分析」核对并移除敏感文字，再选「在 Codex 中打开」。创建命名会话并关联到工单，**不自动发送**。预填内容经本机 `codex://` 链接传递，可能留下系统记录。若客户端未接收预填内容，可先用「复制预填内容」再粘贴。附件和语音请在原生会话中添加。
- 还可关联当前账号最近 500 条非归档主会话。已有会话的设置在原生 Codex 中调整。插件只负责打开、关联和创建会话，不会替代原生输入框。

## 开发与验证

[市场清单](.agents/plugins/marketplace.json) 指向 [可安装目录](plugins/questions)。修改 [源码](questions) 后请重新构建，将产物与插件版本一并提交到默认分支。测试使用 Node 24、Python 3、Chrome 和上述 macOS 客户端。

```sh
cd questions
npm ci
npm run build && npm run typecheck && npm test && npm run test:ui
node tests/session.mjs
python3 tests/probe.py
python3 tests/upgrade.py
```

会话测试在临时目录创建空会话，并通过新进程恢复核对配置，不发送请求给模型。Git 测试仅将 `.invalid` 地址映射到临时仓库，验证两个版本的安装和更新，不代表公网连通性测试。`tests/check.sh` 还会检查本机已安装且尚未填成员的副本。

[MIT 授权及原作者声明](LICENSE) · [Zod 许可证](plugins/questions/ZOD-LICENSE)
