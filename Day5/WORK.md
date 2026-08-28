# Day5 · 我的作答

## 关于 API key(先回答这两问,再动手)
- 我的 sync.so API key 现在存在哪:本地 `Day5/code/.env` 的 `SYNC_API_KEY` 环境变量中（该文件已被 `.gitignore` 排除）；目前尚未填入本终端环境。
- 打开我这个页面的人,能不能看到它(怎么验证的):不能。浏览器只请求本地 `/api/*`，由 `server.js` 在服务端添加 `x-api-key`；搜索 `public/` 确认其中没有 `SYNC_API_KEY` 或 `x-api-key`。

## 撞墙记录(原样贴报错,别转述)
- 第1次卡住:原始响应 `{"error":"服务端尚未配置 SYNC_API_KEY","errorCode":""}`（HTTP 503）/ 原因是当前启动进程没有读取到密钥 / 把 key 放入本地 `.env`，再用 `node --env-file=.env server.js` 启动。
- 第2次:攻击请求 `https://[::ffff:127.0.0.1]/secret.mp4`、`https://[::]/secret.mp4` 和 `https://printer.local/secret.mp4` 都返回 HTTP 503，而不是输入错误 / 实际原因是第一版只过滤常见 IPv4 私网段，没有覆盖 IPv4 映射 IPv6、未指定 IPv6 和内网域名 / 扩充地址分类后均返回 HTTP 400。
- 第3次:代码审查发现提交 Sync 后若本地等待响应超时，任务可能已创建，但页面会允许重试，存在重复扣费风险 / 为每次请求生成唯一 `outputFileName`，超时后先从任务列表恢复；仍无法确认时熔断后续提交并提示先查 Sync 控制台。
- (如果陷入"改A坏B"的循环,原样记在这:)

## 跑通证据
- 截图文件名 / 说明:待配置真实 key 并完成一次生成后补充。
- 我用的视频 URL:https://assets.sync.so/docs/example-video.mp4（官方示例，待真实生成验证）
- 我用的音频 URL:https://assets.sync.so/docs/example-audio.wav（官方示例，待真实生成验证）
- 最终 `status` 变成 `COMPLETED` 了吗:尚未；当前终端未配置真实 key，不能虚构跑通结果。

## 一句话结论
- 这个页面现在不能直接发链接给别人用，因为它是仅绑定本机的教学服务，而且没有登录、额度限制等面向公网的付费接口保护。
