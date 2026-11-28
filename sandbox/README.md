# Roost 独立执行服务

`broker.mjs` 是唯一连接 Docker daemon 的服务。Web 应用只持有内部服务地址和服务令牌，Agent 容器不持有 Docker socket、宿主目录或模型服务密钥。

## 运行配置

- Web 与 broker：同一个至少 24 字符的 `ROOST_SANDBOX_TOKEN`。
- Web：`ROOST_SANDBOX_URL=http://sandbox-broker:8080`。
- broker：`/var/run/docker.sock`、持久卷 `/data`，镜像名 `ROOST_SANDBOX_IMAGE=roost-agent:0.1`。
- Docker 内部网络：名称 `roost-sandboxes`，必须 `internal: true`。
- broker 同时加入应用网络和内部网络，在内部网络使用别名 `roost-sandbox-broker`。8080、8081 均不发布公网端口。
- Agent 动态加入内部网络，以 `http://roost-sandbox-broker:8081` 为 HTTP/HTTPS 代理。代理检查目标协议、端口与 DNS，阻止私网及云元数据地址；内部网络阻止直接外网连接。

从 Roost 根目录构建：

```text
docker build -f sandbox/Dockerfile -t roost-agent:0.1 .
docker build -f sandbox/Dockerfile.broker -t roost-broker:0.1 .
```

Agent 容器以 UID 10001 运行，工作目录为独立命名卷 `/workspace`。默认内存上限 512 MB、0.5 CPU、128 个进程，删除所有 Linux capabilities，根文件系统只读。首次工具调用时创建，之后复用容器、文件和浏览器配置。空闲 15 分钟后自动停止进程，下一次工具调用恢复同一个容器和工作卷；网页当前页需要重新打开。常驻的是角色身份、任务和数据，浏览器进程不会无限占用内存。

后台可使用同一服务令牌调用 `POST /lifecycle/stop-owner`，请求为 `{ownerId}`，返回停止数量。这是只供服务端使用的生命周期接口，没有开放给 Agent 工具。评测用它在每个隔离案例结束后停止浏览器和进程，不删除文件、容器或卷。停止操作与工具调用按 Agent 串行，不会在已持有执行锁时强停该次动作。

## 调用协议

`GET /health` 与 `POST /execute` 都要求 `Authorization: Bearer <token>`。执行请求为 `{ownerId,agentId,taskId,actionId,name,args}`；结果为 `{ok,output,uncertain?}`。服务端审批必须先于调用，broker 本身不接受来自 Agent 的权限声明。

动作 ID 与参数摘要绑定。broker 在执行前刷新动作日志到磁盘，完整回执可以重复读取；断线或进程退出留下的执行中动作返回 `uncertain`，不会自动重放。此时应用应先检查文件或页面，再向用户说明如何继续。

文件工具限制在 `/workspace` 内，拒绝路径穿越和指向工作区外的符号链接；文件读写上限 1 MB。Shell 工具在容器运行，设置超时、进程组终止和输出上限。任意 shell 属于审批操作。

浏览器由容器内常驻 Playwright worker 管理。页面观察返回短期元素编号，点击和输入只接受当前观察中的编号；URL、目标和文本变化使旧编号失效。密码字段不提供给自动输入工具。截图生成在 `artifacts/` 目录。

Docker 隔离用于个人可信管理端下的 Agent 工作空间，管理 broker 仍具有 Docker daemon 权限，应保持内部访问。容器隔离不等同于微型虚拟机隔离。

实际容器集成检查可在已运行的 broker 容器中执行 `node /app/smoke.mjs`。它使用全新测试身份，检查两个独立 Agent 工作区、真实 shell、动作去重、公网 Chromium 页面及截图，最后仅删除本次创建的两个容器和工作卷。

## MCP

`lib/mcp.ts` 使用 MCP SDK 的 Streamable HTTP transport，支持真实初始化、工具发现和调用。默认只接受公网 HTTPS，DNS 在建立连接时校验，拒绝跳转和私网地址。`allowedTools` 是可调用白名单，MCP 返回的 `readOnlyHint` 不能自行绕过 Roost 审批。

隔离协议测试可用 `ROOST_MCP_DEV_ORIGINS` 指定精确的 loopback origin；该例外在 `NODE_ENV=production` 下无效。连接失败发生在调用派发之后时，结果标为 `uncertain`，交由上层核对。
