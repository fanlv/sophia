# 06 · 文件上传、预览与下载

## 上传

`POST /api/v1/upload-file` 需要 `file.write`。后端决定保存位置，新安装使用
`$LOCAL_MEMORY/sophia/data/uploads/`，文件名使用时间戳、随机后缀和原始扩展名。上传端点接受 multipart，
文件体积受运行环境的磁盘与连接条件约束。发送到远端的附件由后端转交 daemon 处理。 [上传处理](../../../backend/cmd/web/handler/file_rw.go) · [远端附件](../../../backend/cmd/web/handler/environment_attachments.go)

## 已登录的文件访问

- 读取与下载需要 `file.read`，修改需要 `file.write`。远端另外按操作校验环境授权，由 daemon 访问该环境的路径。
- 文本编辑接口限制为 1 MiB，写入可携带读取时的版本，发生并发修改时返回冲突。HTML 源码预览可读取最大 20 MiB。
- `GET /api/v1/serve-file` 的媒体预览上限为 10 MiB。登录后加 `download=1` 可流式下载完整文件，大小由实际文件和连接决定。
- 媒体预览只内联指定的图片、音频、视频与 PDF 类型。其他文件类型通过 `application/octet-stream` 和附件响应头下载。
  响应设置 `X-Content-Type-Options: nosniff`，内联 SVG 额外带沙箱 CSP。下载文件名支持 UTF-8 编码及 ASCII 回退。

[本机文件处理](../../../backend/cmd/web/handler/file_rw.go) · [远端文件处理](../../../backend/cmd/web/handler/environment_files.go) · [目录范围](01-filesystem-whitelist.md)

## 已分享的文件

Job 分享可访问该 Job 的会话目录与其历史实际引用的上传附件。独立文件分享可预览目标文件及其同目录范围内的资源，
远端文件由原执行环境提供。推送分享提供该条归档的正文。公开接口使用只读分享凭证和相应预览上限。
[公开分享范围](07-job-sse-and-public.md)
