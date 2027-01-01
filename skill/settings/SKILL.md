---
name: sophia-settings
description: "查看或修改已运行的 Sophia 服务的设置，包括通用配置、Agent、执行环境、AI 提供商配置、Prompt、预置消息和通知 Hook。"
metadata:
  requires:
    bins: ["sophia-cli"]
  cliHelp: "sophia-cli settings --help"
---

# Sophia 设置

用 `sophia-cli settings list` 查看可操作的设置。CLI 使用 `SOPHIA_BASE_URL` 指定的实例，默认探测本机。会话按实例地址保存。首次使用或会话失效时，由用户在交互式终端执行 `sophia-cli auth login`。

```sh
sophia-cli settings get general
printf '%s\n' '{"file_link_origin":"https://sophia.example.com"}' | sophia-cli settings set general --file -
sophia-cli settings get general
```

修改前先读取当前值，按用户要求提交对应字段。修改后读取同一目标核对，遇到冲突时先读取最新版本并核对用户的改动还能否合并。保留命令返回的完整错误。通过 `sophia-cli settings set <section> --help` 查看参数，通过 [设置接口与写入格式](references/settings.md) 核对字段、影响范围和替换语义。

用 `sophia-cli agent list --json` 查找 Agent ID，用 `sophia-cli settings get environment` 查找执行环境 ID，再用 `sophia-cli settings get provider-catalog --env '<environment-id>'` 查找对应环境里的 AI 提供商 ID。修改 Agent 时带上读取到的 `version` 作为 `expectedVersion`。修改消息预设时带上读取到的 `revision` 和完整的 `config.messages`。

AI 提供商环境变量的读取只显示变量名和启用状态。修改一个变量时用 `settings patch provider-env`，整表替换时用 `settings set provider-env`。变量值从受保护的 JSON 文件或 stdin 传入。汇报结果时只列变量名和启用状态。Shell 通知 Hook 会在目标执行环境运行，使用用户指定的脚本内容。
