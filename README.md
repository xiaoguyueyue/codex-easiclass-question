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
- 同一目录下的 `view.key` 仅供本机插件校验缓存页面，权限为 0600；请勿分享或提交到 Git。
- `questions.db` 在同一目录，含本地工单缓存和草稿。只在可信本机使用。MCP 进程存活期间，填写成员后每分钟尝试同步。提交、转交、打回和新建反馈会真实写入，需二次确认；超时先核对原单。
- 安装更新不会通过 Git 分发本机数据。卸载前可备份整个数据目录；需彻底清理时，请退出客户端后自行移走该目录。

## 问题会话

在左下角「设置」中切换成员、指定默认项目，修改会话自动上下文和首次会话内容。两项模板为所有成员共用，各限 4000 字；`{{serial}}` 会被替换为流水号，`{{url}}` 会被替换为当前工单的「原单」地址。默认首次消息在流水号下一行显示简道云地址。自定义模板如需显示地址，请添加 `简道云地址：{{url}}`。上下文随首次消息发送，不是系统指令。刷新按钮与同步时间在同一区域。

- 点击整行查看工单，点击流水号只复制。详情先读本地缓存，后台核对远程工单；核对通过前不允许转交、打回或提交。展开「流程动态」时再加载记录。
- 「截图与附件」中，工单站点同源的常见图片显示为缩略图。点击查看大图，再点切换原始尺寸；使用左右键翻页、Esc 关闭。其他附件、外站图片或加载失败的图片保留链接。签名过期时请刷新原单。
- 选择项目或输入本机绝对路径。未指定目录时由 Codex 决定当前项目。点击 **开始分析** 只跳转到项目的原生新聊天，预填首条消息和设置中的上下文，不附带工单正文、截图或附件。默认提示 Codex 通过原单地址读取资料，实际访问取决于登录状态和权限。**不会发送、排队、创建空会话或修改权限。** 请核对项目、模型、权限及文字后自行发送；图片和文件需自行添加。
- 「预览内容」可检查并复制待填文字。插件会遮蔽有常见标签的密码、测试账号和令牌，但不能识别全部隐私信息。脱敏后的文字和路径通过本机 `codex://threads/new` 链接传给 ChatGPT.app，可能出现在系统诊断中。请勿将敏感信息用于预填。原单和已发送的历史不受影响。
- 新聊天在发送前没有会话 ID。手动发送后，回到问题详情点「关联已有会话」，从最近 500 条未归档主会话中选择；以后可从侧栏或详情直接打开原生会话。取消关联不会删除会话。
- 更新后请重新打开问题页。若升级时客户端仍在使用旧版插件进程而显示「未能显示 问题」，请用 ⌘Q 完全退出 ChatGPT.app 后重新启动，仅关闭窗口不会退出旧进程。需要支持 `codex://threads/new` 的客户端；若未能预填，可复制预览内容到新聊天。

## 开发与验证

[市场清单](.agents/plugins/marketplace.json) 指向 [可安装目录](plugins/questions)。修改 [源码](questions) 后请重新构建，将产物与插件版本一并提交到默认分支。测试使用 Node 24、Python 3、Chrome 和上述 macOS 客户端。

```sh
cd questions
npm ci
npm run build && npm run typecheck && npm test && npm run test:ui
node tests/session.mjs
node tests/conversation.mjs
python3 tests/restart.py
python3 tests/probe.py
python3 tests/upgrade.py
```

会话测试使用临时目录、模拟工单和替代的系统打开函数，核对项目路径、预填文字、脱敏和不创建会话，不操作实际桌面窗口或发送消息。Git 测试仅将 `.invalid` 地址映射到临时仓库，验证两个版本的安装和更新，不代表公网连通性测试。`tests/check.sh` 还会检查本机已安装副本，使用临时数据目录验证空成员状态。

[MIT 授权及原作者声明](LICENSE) · [Zod 许可证](plugins/questions/ZOD-LICENSE)
