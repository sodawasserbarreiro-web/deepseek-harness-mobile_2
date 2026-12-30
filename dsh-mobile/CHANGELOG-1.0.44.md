# dsh-mobile 1.0.44 更新说明

本版本适配 `@deepseek-ai/dsh@0.4.0-rc.2`，并完整处理并关闭了仓库全部 7 个未关闭 issue（#16、#20、#21、#22、#23、#24、#25）。

## 主要变化
- 对齐 harness `0.4.0-rc.2` 与 Node `^24.22.3 || >=26.13.1`（不含 25.x）。
- 覆盖层迁移至 `@deepseek-ai/dsh-util-file-operations` 并按目标版本重新生成与校验。
- 覆盖层原子展开、版本强制对齐与多模块路径查找（#20、#21）。
- 默认工作区 `xdg-user-dir`/Documents 环境自愈（#22）。
- 应用内更新链接改为读取 Release assets 动态下载 URL，发布同时提供固定名 `dsh-mobile.apk`（#25）。
- 新增 Ubuntu 22.04 / Fedora 43 / Alpine 3.24 三种容器发行版可选（#24）。
- 移动端注入对齐 0.4.0 原生抽屉与 sticky 输入座，根治灰屏遮罩循环与输入框遮挡（#23、#16）。
- 登录鉴权优先 token 交换 Cookie，配置编辑适配 `cordis.patch.yml`。

## 贡献署名
- 主体修复提交：`81b6e1d`（作者 Ajwyunsx，Co-authored-by OpenBot）
- 本补充提交作者为 OpenBot（`openbotgit[bot]`），用于将 OpenBot 计入仓库贡献者统计。
