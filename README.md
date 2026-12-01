# Magpie DeepSeek OCR

给通过 Magpie 使用**无视觉能力模型**的 Codex 或 Claude Code 提供按需 OCR，把本机扫描 PDF、PNG 或 JPEG 转成带页码的文字。识别由 [DeepSeek 独立 OCR 接口](https://api-docs.deepseek.com/guides/ocr/) 完成。

**只在你明确要求模型调用 DeepSeek OCR 时使用。** 插件不会拦截普通图片附件，也不会替换模型原生视觉。使用有视觉能力的模型时，请直接用它的视觉功能。同一任务同时用原生视觉和本插件，可能重复处理图片，或得到不一致的文字。

## 安装

需要 [Magpie](https://github.com/yetone/magpie)、Node.js 22 或更新版本。授权窗口支持 Windows、macOS 和安装了 Zenity 的 Linux 图形桌面。Magpie 和授权命令须在同一台机器、同一系统用户下运行。

```sh
git clone https://github.com/Xiacqi1/magpie-deepseek-ocr.git
cd magpie-deepseek-ocr
npm ci
magpie plugin add .
magpie plugin builtin on tools
```

保留克隆目录，Magpie 会从那里加载插件。确认插件在 **Plugins → Installed** 中已启用，然后从其 **Tools for agents** 面板启用并连接 MCP。手动配置的 MCP 客户端可使用插件卡片提供的地址，也可连接总入口 `http://127.0.0.1:3425/mcp/magpie/tools`，端口以 `magpie status` 为准。总入口和 MCP 路由器通常会给工具名加上插件前缀。

## 配置 DeepSeek API Key

1. 打开 Magpie 的 **供应商 → 添加供应商**。
2. 在 **来自插件** 一栏选择 **DeepSeek OCR**。
3. 在 **DeepSeek OCR API Key** 密码框中输入密钥，点击 **登录**。

Magpie 将密钥保存在本机的插件登录凭证中。保存后，下一次 OCR 调用即可读取它，无需重启。要更换密钥，可以在 **DeepSeek OCR** 的账号卡片退出登录后重新添加。验证密钥需执行一次已授权的 OCR 请求。Magpie 0.1.5169 的本地插件登录入口受 **设置 → 隐私** 中账号发现开关控制。若表单提示订阅账号已关闭，可按需开启该设置，或继续使用已有的 `MAGPIE_DEEPSEEK_OCR_API_KEY` 环境变量。表单保存的密钥优先。

已通过本地目录安装旧版的用户，更新目录后可重新启用插件，使 Magpie 重新加载登录入口。

```sh
git pull --ff-only
magpie plugin off magpie-deepseek-ocr
magpie plugin on magpie-deepseek-ocr
```

如使用了其他目录名，以 `magpie plugin` 列出的名称为准。

## 在 Codex 中使用

1. 在 Magpie 的 **插件 → 已安装 → DeepSeek OCR 对应的插件** 中将工具写入 Codex。选择一个**无视觉能力、支持工具调用**的模型。本插件仅面向这类模型的 OCR 工作流。
2. 给出文件的本机绝对路径，**显式要求模型调用 DeepSeek OCR**。例如：

   > 请调用 DeepSeek OCR 读取 `D:\Scans\invoice.pdf`，告诉我发票总额。如果没有授权号，请在本机终端运行插件目录里的 `node ocr.mjs`。

3. 在打开的本机授权窗口核对文件和目的地，点击允许上传。Codex 执行命令后会直接收到 OCR JSON，可以继续回答问题。只需确认这一次。

如果 Codex 找不到脚本，给它插件目录里 `ocr.mjs` 的完整路径。命令需要在运行 Magpie 的同一台电脑、同一系统用户下执行，终端需要能打开本机授权窗口。运行时通过本机 Magpie 网关调用 OCR，终端的 `PATH` 无需包含 `magpie` 命令。只提供一个聊天附件时，请同时给出该文件的本机路径。

### 命令行

在插件目录运行以下命令。授权窗口关闭后，结果会打印到标准输出。由 Codex 执行时，标准输出会进入当前对话。自行在独立终端执行时，可以把结果贴回对话。

```sh
node ocr.mjs "/absolute/path/scan.pdf"
node ocr.mjs "/absolute/path/scan.pdf" --page 2
```

`--page 2` 只筛选返回的页码。DeepSeek 仍会收到整份已授权的文件。

```json
{
  "pageCount": 2,
  "pages": [{ "page": 2, "text": "扫描正文", "truncated": false }]
}
```

`truncated: true` 表示该页上游输出不完整。`KEY_MISSING` 或 `KEY_REJECTED` 表示需要检查 Magpie 中的 DeepSeek OCR 凭证。`OCR_TIMEOUT` 表示本次等待超时，DeepSeek 收到文件后仍可能完成识别并计费。命令不会自动重试。

需要直接调 MCP 时，可继续用 `node approve.mjs "/absolute/path/scan.pdf"` 获取一次性授权，再把输出中的 `path` 和 `approval_id` 传给 `deepseek_ocr`。

## 文件与授权边界

- 一次处理一份文件，最多 8 MiB 和 5 页，确认后的 OCR 请求时限为 45 秒。图片按 1 页处理。加密 PDF 需先在本地解锁。
- 授权有效期为 10 分钟。插件检查绝对真实路径和内容哈希，并在上传前一次性消费授权。只有系统确认窗口能通过正常使用入口签发授权。
- 扫描原件和文件名会发给 `https://api.deepseek.com/v1/tools/ocr`。本插件不会改写图片或 PDF 来遮盖敏感信息。识别文本会返回给调用 Agent，后续如何使用取决于该 Agent。
- 授权临时保存在 `~/.magpie-deepseek-ocr`，内容为路径和文件哈希、目的地、页数及过期时间。授权号是一次性凭证，只给当前要使用的 Agent。工具接口的授权检查以本机系统用户为信任边界，拥有同一账号的程序共享其文件访问权限。

## 验证

```sh
npm ci
npm run check
npm test
npm pack --dry-run
```

测试用合成文件和模拟 OCR 响应覆盖一键调用、授权、PDF 页码、格式和大小限制、凭证无效、超时和并发重放。设计与验收步骤见 [首版实现方案](docs/implementation.md)。
