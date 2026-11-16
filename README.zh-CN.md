# Respire for OMP

[English](README.md) | 简体中文

omp **18.20.3** 原生记忆插件，npm 包名为 `@rsrsai/omp`。每次回答前自动召回相关记忆标题，支持显式存储前缀，并在正常请求结束后进行有界后台存储复查。插件只调用 `rsrs --client-only`。

## 安装

需要 omp 18.20.3、可用的 `rsrs` 和已运行的宿主 runtime：

```sh
rsrs --version
rsrs --client-only status --json
omp plugin install @rsrsai/omp
```

本地开发可运行 `omp plugin install ./respire-omp`；单次加载可运行
`omp --extension ./respire-omp/lib/index.js`。安装或修改后重启 omp，使用
`omp plugin list` 或 `/extensions` 确认加载。

无需 `rsrs inject`、AGENTS.md 规则块、Skill、MCP 或手写系统提示词。若旧方案已经注入 Respire 规则，只移除旧块，避免重复。

## 使用

正常提问即可，匹配的记忆标题作为隐藏请求上下文提供，模型按需读取正文。

明确保存一条已确认的事实时，以 `记：`、`存：`、`记录：`、`记住：` 或 `remember:` 开头：

```text
记：这个项目的发布检查必须包含一次 Windows 冒烟测试。
```

前缀只创建 pending 请求，插件不会直接写入。主模型须检查同题候选并通过受保护的 rsrs CLI 完成保存。存储前缀不要求执行事实中描述的工程任务。更新和合并也属于真实写入；未知结果必须先只读核实，不能盲目重试。

`/nomem` 或 `#nomem` 开头可跳过本条消息的自动记忆处理，不影响后续消息。疑似凭据不发送到引擎；不要提交密码、token 或私钥。

## 行为

- 最多 5 条召回标题、1500 字符，只进入模型请求上下文，不改写用户消息和会话历史。
- 通过 `before_agent_start` 增加稳定记忆规则，不替换 omp 原有提示词。
- 支持交互和 RPC 输入；扩展生成的输入不触发处理。
- 每个正常结束的合格请求最多启动一次独立后台复查；中止、失败和续跑不启动。
- 新输入、会话切换/分支和退出会取消未完成调用。
- 可识别的 important 写入及合并先校验父节点；无法验证目标库的 MCP 记忆写入直接拒绝。
- UI 只显示固定的脱敏失败/pending 提示，后台模型文字及对话正文不进入 UI 或历史。

后台通过宿主提供的 `@oh-my-pi/pi-ai` 使用当前模型，最多提取一条有依据的事实、8 次有界记忆调用和一次去重写入，总计最多 30 秒。不会启动可见续跑，也不会自动保存整段会话。

## 更新、卸载与排查

```sh
omp plugin install @rsrsai/omp@<version>
omp plugin uninstall @rsrsai/omp
omp plugin doctor
```

卸载保留引擎和记忆库。召回不可用时，在 omp 的执行环境运行 `rsrs --version` 和 `rsrs --client-only status --json`。登录、解锁和 runtime 状态由 rsrs 自身流程处理。Windows 的 npm shim 需要 PowerShell 7.3+；可用 `omp --respire-rsrs /path/to/rsrs.exe` 指定原生程序。

## 开发

```sh
npm ci
npm run check
npm run behavior
npm run verify:package
```

测试使用合成模型和记忆桩。插件自身无需构建或安装运行时依赖。
