# 04 · IM 网关接入控制

Sophia 支持飞书/Lark 和个人微信 iLink。网关由 `backend/cmd/web/handler/im_gateway.go` 装配，并由
`backend/pkg/messaging` 适配两个平台。

## 准入与路由

- 飞书群消息按机器人被提及来匹配群聊回复，由「角色分工」中的群聊回复 Agent 执行。
- 私聊按平台的管理员名单派发。飞书比较设置中的发送者 ID，微信比较 iLink 用户 ID 白名单。未配置管理员时结束派发。
- 已配置管理员时，来自其他发送者的私聊会退出执行流程。微信会把来访者加入待处理联系人列表，最多保留 20 条。
  同一发送者的提示日志按一分钟间隔记录。
- 管理员私聊先处理已知命令，其余消息进入关联 Job 的队列。新 Job 使用会话已指定的 Agent 或「角色分工」中的 IM 会话 Agent，
  并使用该 Agent 的执行环境和默认配置。既有 Job 按保存的会话继续运行。

网关按聊天顺序解析 Job 绑定，然后异步处理队列。回复需要下发本机文件时复用本机文件白名单。
[消息路由与准入](../../../backend/cmd/web/handler/im_gateway.go) · [文件白名单](01-filesystem-whitelist.md)
