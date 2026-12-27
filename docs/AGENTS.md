## 当前文档入口

- 产品功能、安装与部署见中英文 README。 [简体中文](../README.zh-CN.md) · [English](../README.md)
- iOS 功能与验证边界见 [iOS README](../ios/README.md)。两端样式约定见 [Web](web-ui-design.md) 和 [iOS](ios-ui-design.md)。
- 现行实现的参考入口包括 [消息与事件流](arch/message-to-sse-pipeline.md) 和 [权限与访问控制](arch/permissions/README.md)。
- `feature/` 保存各次需求与方案，`multi-user/` 保留早期多用户方案的历史记录。

### docs 文档规范

* 文件名是如果是 feature 应该是 feature-YYYY-MM-DD-xxx.md , 比如 feature-2026-05-03-user-input-logging.md，依次类推。
* 多文件方案允许用同名子目录组织：目录命名沿用 `feature-YYYY-MM-DD-xxx/`，子目录内的文件可用 `<编号>-<小标题>.md`（如 `00-overview.md` / `01-architecture.md`）做内部排序，无需重复日期前缀。
* 方案文档里面不要有代码细节，是功能的描述。
* 文档在不丢失细节的情况下，尽量保持简洁，不要长篇大论。
