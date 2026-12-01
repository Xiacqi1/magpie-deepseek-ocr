# Magpie DeepSeek OCR

在 Magpie 连接的 Codex 或 Claude Code 中，把本机扫描 PDF、PNG 或 JPEG 提取成带页码的纯文本。插件使用 [DeepSeek 独立 OCR 接口](https://api-docs.deepseek.com/guides/ocr/) 和单独配置的 DeepSeek API Key。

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

## 提取文字

1. 在另一个本机终端进入插件目录，指定要发送的文件。

   ```sh
   node approve.mjs "/absolute/path/scan.pdf"
   ```

   Windows 路径示例为 `D:\Scans\scan.pdf`。对话框会显示完整路径、页数、大小、SHA-256 和 DeepSeek 地址。确认发送后，命令返回 `path` 和 `approval_id`。

2. 将这两个值交给当前对话中的 Agent，请它调用 `deepseek_ocr`。只需第 2 页时可传 `page: 2`。**页码只筛选返回内容，DeepSeek 仍会收到整份文件。**

   ```json
   {
     "pageCount": 2,
     "pages": [{ "page": 2, "text": "扫描正文", "truncated": false }]
   }
   ```

`truncated: true` 表示该页上游输出不完整。遇到凭证问题会返回 `KEY_MISSING` 或 `KEY_REJECTED`。超时返回 `OCR_TIMEOUT`。DeepSeek 收到文件后仍可能完成识别并计费，插件默认不重试。需要重试时由用户重新授权。

## 文件与授权边界

- 一次处理一份文件，最多 8 MiB 和 5 页，调用时限为 45 秒。图片按 1 页处理。加密 PDF 需先在本地解锁。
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

测试用合成文件和模拟 OCR 响应覆盖授权、PDF 页码、格式和大小限制、凭证无效、超时和并发重放。设计与验收步骤见 [首版实现方案](docs/implementation.md)。
