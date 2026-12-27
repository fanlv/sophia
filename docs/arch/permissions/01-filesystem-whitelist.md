# 01 · 文件系统白名单

文件接口先校验路由所需权限，并根据 Job、Session、Agent 或显式环境 ID 选择文件所在机器。
远端需要对应的环境授权，由 daemon 校验路径。本机文件使用以下规则。 [环境选择入口](../../../backend/cmd/web/handler/environment_files.go)

## 1. 白名单的来源 —— `allowedRoots()`

入口：`backend/cmd/web/handler/file_rw.go` 中的 `allowedRoots()`。

返回的根目录（按顺序）：

1. `$LOCAL_MEMORY` —— 启动时必须显式设置的本地记忆库根目录。
2. `typepath.UploadsDir()` —— 新安装使用 `$LOCAL_MEMORY/sophia/data/uploads/`。
3. Agent 目录 —— 本机 Agent 绑定的绝对路径，用于文件访问校验。
4. `$HOME` —— 由本地文件服务解析得到，**默认始终包含**。这一项是为了让"选目录"对话框可以从家目录起步浏览，并接受用户把 Agent 的工作目录设在家目录内。

## 2. 白名单的判定 —— `isPathInAllowedRegion`

入口：`backend/cmd/web/handler/file_rw.go` 中的 `isPathInAllowedRegion(filePath)`。

本机路径必须匹配 `allowedRoots()` 中至少一个根目录，并通过私有路径检查。Agent 配置与绑定状态、文件批注、阅读器和 APNs 私有数据由各自接口访问。部分已认证的读取和浏览接口还接受受 `os.Root` 约束的系统临时目录。 [本机文件访问](../../../backend/cmd/web/handler/file_read_access.go)

## 3. 路径包含判定 —— `hasPathPrefix`（Symlink-aware）

入口：`backend/cmd/web/handler/file_rw.go` 中的 `hasPathPrefix(filePath, root)`。

行为分两种情况：

- **`filePath` 完整可解析**（叶子已存在）：`FileEvalSymlinks` 解析双方真实路径，**只信解析后的真实路径**。这是为了堵"白名单内的 symlink 指向白名单外目录"的口子。
- **`filePath` 叶子不存在**（写新文件场景）：从叶子向上找最深的"已存在祖先"，对它做 symlink 解析，再把剩余不存在的后缀拼回去比较。这样即便叶子不存在，也能保证祖先链上的任何 symlink 都被穿透检查。

### 已知 TOCTOU 局限

本机普通文件接口的路径检查与读写分开执行，依赖可信本地用户维护文件系统。远端文件读写通过 `os.Root` 约束实际操作，具体边界见下文。

缓解措施：

1. `ReadFile / WriteFile / ServeFile` 三个写/读关键路径在拿到 syscall 句柄前**再做一次** `isPathInAllowedRegion`（双重检查）。
2. 部署假设：宿主机 FS 只有受信本地用户可写。
3. 不能满足上述假设的部署，应该把白名单根目录放进 chroot / container 里，让 OS 层把外部树彻底隐藏。

## 4. 所有受白名单约束的入口

| 文件 | 入口 | 用途 |
|------|------|------|
| `backend/cmd/web/handler/file_browse.go` | `ListDir` | 目录浏览 |
| `backend/cmd/web/handler/file_browse.go` | `MkDir` | 创建子目录 |
| `backend/cmd/web/handler/file_browse.go` | `FileExists` | 检查文件存在性（白名单外**静默返回 `exists:false`**，避免被穷举探测） |
| `backend/cmd/web/handler/file_browse.go` | `SearchFiles` | 关键词搜索；带 3s 超时和 depth=5、maxResults=20 限制 |
| `backend/cmd/web/handler/file_browse.go` | `AddRecentDir` | 写"最近使用目录"前必须落在白名单内 |
| `backend/cmd/web/handler/file_rw.go` | `ReadFile` | 读取（含进 syscall 前的二次校验） |
| `backend/cmd/web/handler/file_rw.go` | `WriteFile` | 写入（含进 syscall 前的二次校验） |
| `backend/cmd/web/handler/file_rw.go` | `ServeFile` | 预览与下载，复用路径规则和 MIME 白名单 |
| `backend/cmd/web/handler/file_rw.go` | `isPathAllowedForServe` | 仅是 `isPathInAllowedRegion` 的别名包装 |
| `backend/cmd/web/handler/im_gateway.go` | IM 文件下发链路 | 也复用同一份白名单 |

## 5. 默认浏览根

`backend/cmd/web/handler/file_browse.go` 的 `defaultBrowseRoot()`：客户端不传 `path` 时，挑 `allowedRoots()` 第一个非空项作为浏览起点（默认是 `$LOCAL_MEMORY`），而**不是** `$HOME`，避免误配置时把整个家目录暴露出去。

Web 和 iOS 的目录查看需要 `file.read` 权限。本机允许逐级浏览通往白名单根目录的上级。白名单外的上级目录只显示通往授权路径的子目录。

## 6. 远端与阅读器

远端文件请求需要用户拥有对应的环境文件权限。daemon 从配置的授权根目录打开路径，通过 `os.Root` 读写，并保护自身状态目录。
阅读器同样按环境进行文件校验，文库目录和批注额外按登录账号和环境保存。 [daemon 文件操作](../../../backend/pkg/daemon/workspace.go) · [阅读器文件接口](../../../backend/cmd/web/handler/reader_files.go)

## 7. 错误响应

本机白名单拒绝的典型响应如下。

```json
{ "code": -1, "msg": "access denied: path is outside allowed directories" }
```

HTTP Status：`403 Forbidden`。

本机 `FileExists` 对白名单外的路径返回 `200` 与 `{"exists": false}`。远端接口按实际错误映射状态，例如授权根目录外返回 `403`。
