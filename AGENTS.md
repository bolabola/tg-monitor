# AGENTS.md — tg-monitor 运维手册与变更记录

给 AI 助手和维护者看的执行文档。功能和配置说明见 [README.md](README.md)；本文件记录**部署现状、运行注意事项、已知问题和变更历史**。改动后在「变更记录」追加一条。

> **本仓库是公开仓库**：不要写入服务器 IP、账号、bucket 名或任何密钥。生产主机的具体信息记录在私有仓库 `bolabola/wxbot` 的 `AGENTS.md` 中（两个服务部署在同一台机器上）。

## 部署现状（2026-12-08 起）

- 与 wxbot 同机部署，运行用户 `bot`（非 root），目录 `/home/bot/tg-monitor`。
- 机器是 ARM（aarch64）；Node v25.9.0 由 nvm 安装，使用 PM2 6；systemd 单元 `pm2-bot` 负责开机拉起。
- 不监听任何端口，只有出站连接：MTProto 连接到 Telegram DC，Bot API 连接 `api.telegram.org`，翻译默认发往 DeepSeek，可通过 `TRANSLATE_PROVIDER=cloudflare` 切换到 Cloudflare Workers AI。
- 不在仓库中、需要随机器保存的文件：
  - `.env`：凭据和 `TELEGRAM_SESSION`
  - `channels.config.json`
  - `.state.json`：各频道的读取游标
  - `blacklist.txt`：受仓库跟踪，但服务器上的版本比仓库多几行本地修改

  这些文件每天由 wxbot 仓库中的 R2 备份脚本一并备份。

### 常用命令

```bash
sudo -iu bot bash -c '. ~/.nvm/nvm.sh; pm2 ls'
sudo -iu bot bash -c '. ~/.nvm/nvm.sh; pm2 logs tg-monitor --lines 50'
# 更新
sudo -iu bot
cd ~/tg-monitor && git pull --ff-only && . ~/.nvm/nvm.sh && npm ci
pm2 delete tg-monitor && pm2 start ecosystem.config.cjs && pm2 save
```

- 修改了 `ecosystem.config.cjs`（`env`、`max_memory_restart` 等）后，必须先 `pm2 delete` 再 `pm2 start ecosystem.config.cjs`，`pm2 restart` 不会重新读取这些配置。
- 只改代码时，`pm2 restart tg-monitor` 就够了。
- 查看每日翻译用量可执行 `sudo -iu bot bash -c '. ~/.nvm/nvm.sh && cd ~/tg-monitor && npm run usage'`。本机 `.translation-usage.json` 只存汇总，按 UTC 换日，重启后接续统计。

### 运行注意事项

- **同一个 `TELEGRAM_SESSION` 不能同时在两处运行**：Telegram 可能判定授权重复，使会话失效，届时需要用 `gen-session.js` 重新登录（要用手机接收验证码）。迁移时必须先停旧实例，再启动新实例。
- 服务停机后重新启动的行为由 `FETCH_ON_START` 决定（见 README）。当前生产环境为 `false`：启动时把游标对齐到最新消息，停机期间的消息不会补发。
- 日志轮转由 pm2-logrotate 负责：单文件 10M，保留 5 份，压缩。PM2 的日志在 `~/.pm2/logs/tg-monitor-{out,error}.log`。

## 日志设计

`src/log-throttle.js` 提供 `logThrottled(key, message, { level, windowMs })`：同一个 key 在窗口期内只打印一次，下一次打印时附上“期间又出现 N 次”。凡是会按固定频率反复失败的地方都应使用它，不要直接写 `console.error`。

| 位置 | key | 窗口 |
| --- | --- | --- |
| 定时拉取 / 补拉失败（`monitor.js`） | `fetch:<频道>:<错误摘要>` | 10 分钟 |
| 重连失败、客户端错误、推送更新处理失败 | `reconnect:` / `client:` / `update:` 前缀 | 10 分钟 |
| 翻译失败（`translator.js`） | `translate:<服务>:<HTTP 状态 + 错误码>` | 10 分钟 |
| 翻译配置缺失或无效（`translator.js`） | `translate:config:<原因>` | 1 小时 |
| 翻译用量读写失败（`translation-usage.js`） | `translate:usage` | 10 分钟 |
| gramjs 内部 warn/error（`telegram-logger.js`） | 消息原文 | 1 分钟 |
| Node 进程 warning（`app.js`） | warning 文本 | 1 小时 |

- `src/telegram-logger.js`：`QuietTelegramLogger` 作为 `baseLogger` 传给 `TelegramClient`。gramjs 在网络抖动时会通过 `if (_log.canSend(level)) console.error(err)` 打印整个错误对象和堆栈。这里让 `canSend()` 永远返回 false 来屏蔽这些输出，gramjs 自己的 warn/error 文本则改成一行并限流。
- 翻译失败和 Bot API 失败只打印一行摘要，不再打印整段响应 JSON。
- 每次启动时 stderr 会出现 3 行 `--localstorage-file` 警告：这是 Node 25 与依赖 store2 的组合导致的，无害，可以忽略。

## 内存

- 正常情况下 RSS 约 130–240M。`ecosystem.config.cjs` 中 `max_memory_restart: '300M'` 是兜底保护，用户要求保持 300M。
- **glibc 碎片问题（已修复）**：转发媒体时会反复分配和释放大块 Buffer（最大 50MB）。glibc 的 mmap 阈值是动态的，释放大块后会被调高，之后的大 Buffer 改从 brk 主堆分配，free 后无法归还系统，RSS 一路涨到 300M 被重启（以前大约每 10 小时一次）。实测：JS heap 只有约 35M，`malloc_trim(0)` 能把 RSS 从 229M 降到 131M。修复方法是在 `ecosystem.config.cjs` 的 `env` 中固定 `MALLOC_MMAP_THRESHOLD_=131072` 和 `MALLOC_TRIM_THRESHOLD_=1048576`。
- **仍在观察**：修复后发现 V8 自己的 heap 会被撑大且不回收（heapTotal 158M，heapUsed 只有 25M），RSS 稳定在约 240M。如果再次频繁触发 300M 重启，可以考虑在 `node_args` 中加 `--max-old-space-size` 等参数限制 V8 heap，修改前需验证媒体转发不受影响。
- 排查方法：
  - 用 `/proc/<pid>/smaps` 按映射汇总，区分 `[heap]`（glibc）和匿名映射（V8）。
  - 给进程发 `SIGUSR1` 打开 inspector，再通过 CDP 调用 `HeapProfiler.takeHeapSnapshot`。PM2 的 `km:heapdump` 不会生成文件。
  - 用 gdb 执行 `call malloc_trim(0)`，可以判断内存是否属于碎片。

## 已知问题

- 2026-07 之前曾因 `Watcher Guru` 频道每次拉取都报 `CHANNEL_INVALID`，刷出约 85 万行错误日志。该频道已从配置中移除。现在同类问题会被限流，日志不会再爆炸。
- DeepSeek 余额不足时翻译返回 402 `insufficient_balance_error`，消息会以原文转发。

## 变更记录

### 2026-12-18 切换 Cloudflare 模型至 Gemma 4 26B 并拦截未翻译复读

- `@cf/zai-org/glm-4.7-flash` 在关闭思考并配合当前忠实翻译提示词时，容易原样复读英文快讯/财报且偶发错译数字，线上切换为 `@cf/google/gemma-4-26b-a4b-it` 并在 `.env` / `.env.example` 中标注。
- 为 `@cf/google/gemma-4-26b-a4b-it` 开启 `chat_template_kwargs: { enable_thinking: false }`（默认思考耗时 10–30s 且易超时）。
- `translator.js` 增加未翻译复读检测（返回与原文一致且未译出中文时记为 `untranslated` 失败且不写入缓存）；`translation-usage.js` 优先累加 Cloudflare API 实报的 `usage.neurons`。

### 2026-12-18 减少翻译时附加的说明和表情

- Cloudflare 和 DeepSeek 共用忠实翻译提示词。转发和缓存前，对照原文清理额外的翻译标题、末尾译注和多出的表情。
- 清理后为空时转发原文，不缓存空结果。用量仍按实际请求统计，不额外调用翻译服务。

### 2026-12-18 降低翻译用量并增加每日统计

- Cloudflare 精简翻译提示词，GLM-4.7-Flash 关闭思考。跳过没有待译正文的消息，同一服务和模型下合并相同请求，译文在内存中最多缓存 1000 条、有效 24 小时。
- `npm run usage` 查看最近 30 天的 Token 统计和 GLM-4.7-Flash 预估 Neurons。用量缺失单独计数，统计异常不会中断转发。

### 2026-12-18 新增 Cloudflare Workers AI 翻译

- `translate` 处理器支持通过 `.env` 的 `TRANSLATE_PROVIDER` 切换服务，未设置时沿用 DeepSeek。Cloudflare 使用 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN` 和可选的 `CLOUDFLARE_MODEL`。
- 服务报错或返回空译文时仍转发原文。运行 `npm test` 可离线验证两种服务的请求、响应和错误处理。

### 2026-12-08 迁移

- 从旧服务器（root 运行）迁移到新的 ARM 主机，改由 `bot` 用户运行。`.state.json` 在停机后同步，Telegram 会话无需重新登录。
- 新增本文件和 `CLAUDE.md`。

### 2026-12-07 `cc0da13` 恢复 `max_memory_restart` 为 300M（用户要求）

### 2026-12-07 `5d8ebe7` 修复 glibc 碎片导致的 RSS 增长

- `ecosystem.config.cjs` 加入 `MALLOC_MMAP_THRESHOLD_` 和 `MALLOC_TRIM_THRESHOLD_`，详见上文「内存」。

### 2026-12-07 `25cbd78` 抑制重复错误日志

- 新增 `src/log-throttle.js` 和 `src/telegram-logger.js`；`monitor.js`、`translator.js`、`forwarder.js`、`app.js` 改为单行摘要并限流，详见上文「日志设计」。
- 背景：PM2 日志曾累计约 200M（错误日志 96 万行），且当时没有配置日志轮转。
