# 运行第五关

API key 只保存在本地 `.env`，由 Node 服务端读取；浏览器页面拿不到 key。

## 环境要求

- **Node.js 22.5 或更高版本**（数据库使用该版本开始提供的内置 `node:sqlite`）
- 可用 `node --version` 查看当前版本；Node 20 等旧版本无法启动本项目

```powershell
cd Day5/code
Copy-Item .env.example .env
# 用文本编辑器把 .env 中的 your_sync_api_key_here 换成真实 key
node --env-file=.env server.js
```

然后打开 <http://127.0.0.1:3005>。

页面默认填入 Sync 官方示例视频和音频。勾选额度确认后再生成，因为 API 会消耗账户额度。

如果页面提示“提交结果不确定”，不要立即重启重试：先去 Sync 控制台确认任务是否已创建，避免重复扣费。

生成任务会持久化到本地 SQLite：`data/sync-studio.db`。数据库保存任务元数据和结果地址，不保存 API key；刷新页面或重启服务后会自动恢复最近任务。

服务运行时可执行无付费风险的安全回归：

```powershell
node security-test.js
```
