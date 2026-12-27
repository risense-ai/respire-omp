# Respire for OMP

[English](README.md) | 简体中文

omp **18.20.3** 原生记忆插件，npm 包名为 `@rsrsai/omp`。每次回答前自动召回相关记忆标题，支持显式存储前缀，并在正常请求结束后进行有界后台存储复查。插件通过内置的零依赖 HTTP 客户端直连 Respire Runtime `/v1/*`。

## 安装

需要 omp 18.20.3 和支持 `/v1/*` 记忆 API 的 Respire Runtime。受保护写入还要求 health 提供身份字段，并由服务端校验写入作用域（Respire #215）。

```sh
omp plugin install @rsrsai/omp
```

本地开发可运行 `omp plugin install ./respire-omp`；单次加载可运行
`omp --extension ./respire-omp/lib/index.js`。安装或修改后重启 omp，使用
`omp plugin list` 或 `/extensions` 确认加载。

无需安装 CLI、AGENTS.md 规则块、Skill、MCP 或手写系统提示词。若旧方案已经注入 Respire 规则，只移除旧块，避免重复。

客户端从 `RSRS_DATA_DIR` 或 `~/.rsrs` 查找主库根目录，读取 `runtime/endpoint.json` 并通过 `/v1/health` 验证。仅在端点无法连接时继续检查 `RSRS_RPC_PORT` 或 15169 端口；元数据无效、身份不匹配和拒绝访问会明确报错。认证使用 `RSRS_RPC_TOKEN` 或根目录内的 `runtime/token`，不要把凭据放进提示词。旧的 `--respire-rsrs` 程序路径参数已移除。

## 使用

正常提问即可，匹配的记忆标题作为隐藏请求上下文提供，模型按需读取正文。

明确保存一条已确认的事实时，以 `记：`、`存：`、`记录：`、`记住：` 或 `remember:` 开头：

```text
记：这个项目的发布检查必须包含一次 Windows 冒烟测试。
```

前缀只创建 pending 请求，输入钩子不会直接写入。主模型须检查同题候选，并使用插件直接注册的工具：`respire_memory` 读取策略、召回、候选、正文、树/分类和回执；`respire_memory_remember`、`respire_memory_update`、`respire_memory_merge` 完成写入。挂接使用 update 的 `parent_id`。存储前缀不要求执行事实中描述的工程任务。更新和合并也属于真实写入；未知结果须保留 `operation_id`，只读查询回执并核实正文，不能盲目重试。

`/nomem` 或 `#nomem` 开头可跳过本条消息的自动记忆处理，不影响后续消息。疑似凭据不发送到引擎；不要提交密码、token 或私钥。

## 行为

- 最多 5 条召回标题、1500 字符，只进入模型请求上下文，不改写用户消息和会话历史。
- 通过 `before_agent_start` 增加稳定记忆规则，不替换 omp 原有提示词。
- 支持交互和 RPC 输入；扩展生成的输入不触发处理。
- 每个正常结束的合格请求最多启动一次独立后台复查；中止、失败和续跑不启动。
- 新输入、会话切换/分支和退出会取消未完成调用。
- important 写入及合并先校验父节点；客户端在发送前再次检查 Runtime health，并提交固定身份的 `expected_scope`。readonly/off 模式禁止写入。
- 拒绝外部 remember/update/attach/extract/forget/restore 记忆工具，包括带命名空间的变体；仅豁免插件实际注册的精确名称。Runtime 契约没有 restore/extract 对应接口，因此不暴露这两个操作。
- 拒绝含 `/v1/memories` 的 Shell 命令及无法验证目标的 HTTP 写入，记忆读取也应使用直接工具。这会保守地拦截其他 HTTP 写入；守卫并非通用 Shell 沙箱，无法检查任意脚本、别名或编码命令。
- UI 只显示固定的脱敏失败/pending 提示，后台模型文字及对话正文不进入 UI 或历史。

后台通过宿主提供的 `@oh-my-pi/pi-ai` 使用当前模型，采用双轨写入：先将简明过程日记存为 `trivial`，再将最多一条有依据的可复用事实存为 `important`。已有主题通过 `update` 原位演进，新重要事实经候选复查并验证父节点后使用 `remember`。每次写入均回读验证，最多 18 次有界记忆调用，总计最多 45 秒。不会启动可见续跑，也不会自动保存整段会话。

## 更新、卸载与排查

```sh
omp plugin install @rsrsai/omp@<version>
omp plugin uninstall @rsrsai/omp
omp plugin doctor
```

卸载保留 Runtime 和记忆库。召回不可用时，检查 Runtime 的 `/v1/health`、发现目录及 omp 环境中的本地认证。登录和解锁通过 Respire 的账号/记忆库界面完成，插件不管理账号，也不收集密码。接口缺失、拒绝访问和作用域不匹配都会明确失败；写入不会自动重试。

## 开发

```sh
npm ci
npm run check
npm run behavior
npm run verify:package
```

测试使用合成模型和隔离的本机 Runtime HTTP fixture，覆盖 `agent_end` 认证链路、负温度事实、写前检查及未知写入；这些检查不能替代真实 Runtime 和模型供应商的验收。插件自身无需构建或安装运行时依赖。
