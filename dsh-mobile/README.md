# DSH 手机版（dsh-mobile）

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 Android 手机版：App 内置 proot + 可选 Linux 容器（Ubuntu 22.04 / Fedora 43 / Alpine 3.24），容器内运行 Node.js + `@deepseek-ai/dsh web`，用 WebView 加载其 Web UI 并注入移动端适配样式，界面为 DeepSeek 同款风格。

## 功能

- **多发行版容器（#24）**：设置页可选 Ubuntu 22.04（默认，USTC base arm64 tar.gz，apt 源仅 Ubuntu 写入）、Fedora 43（USTC Fedora Container Base aarch64 **OCI tar.xz**，自动解 OCI `index.json` → manifest → 各 layer blob 并合并，含 `..` 防穿越/whiteout/符号链接与硬链接容错，dnf/dnf5 装工具链与 `openssh-server`，Node 走 `/opt/node` 官方 tar）与 Alpine 3.24（USTC minirootfs 3.24.4，`/etc/apk/repositories` 同时写 USTC `v3.24/main` 与 `v3.24/community`，**跳过 glibc 官方 Node tar**，直接 `apk add --no-cache nodejs npm`，仓库内 nodejs `24.24.0-r0`、npm `11.x` 均满足要求）。切换已安装容器的发行版会弹「清空容器并重新安装」确认，rootfs 写入 `.dsh-distro` 标记，安装时若与已装发行版不一致会明确报错拒绝混装。rootfs/Node/Termux/apk/apt/dnf 相关镜像默认走国内源（USTC/npmmirror）
- **Node 版本要求（#20/#21 关联）**：`@deepseek-ai/dsh@0.4.0-rc.2` 的 `engines.node` 为 **`^24.22.3 || >=26.13.1`**（24.22.3 ≤ v < 25 或 v ≥ 26.13.1，**25.x 不满足**）。Node 检查同时支持官方 `/opt/node` 头文件、`/usr/include/node` 头文件与 Alpine `/lib/apk/db/installed` 的 `P:nodejs`/`V:` 版本解析；node/npm/dsh bin 按 `/opt/node/bin` → `/usr/local/bin` → `/usr/bin` 自适应探测，兼容老容器已有安装前缀。0.4.0 已移除 `node-pty`（核心由 exec host 与预编译原生包支持），残留 `node-pty` 仅在老容器找到时自检重建，找不到不报错，编译工具链安装失败只记警告不阻断安装
- **干净工作目录与默认工作区（#22）**：dsh 的 HOME 与 cwd 是容器内独立的 `/home/dsh`；安装容器配置与每次 `dsh web` 启动前幂等创建 `/home/dsh/Documents`、`/home/dsh/Documents/deepseek-harness`，写入 `/usr/local/bin/xdg-user-dir`（0755，DOCUMENTS 返回 `/home/dsh/Documents`）与 `~/.config/user-dirs.dirs`、`/etc/xdg/user-dirs.dirs`，老容器升级免重装生效
- **SD 卡目录映射**：外置 SD 卡 bind 到容器 `/mnt/sd` 和工作目录内 `/home/dsh/sd`；`/sdcard/dsh-shared` 兜底映射到 `/mnt/shared` 与 `/home/dsh/shared`，打开工作区即可看到 sd/ shared/ 两个入口，方便传入/传出文件
- **手机版界面**：注入的 `mobile.css` 强制 dsh Web UI 适配手机屏幕比例（弹窗不溢出、右栏/详情面板按内容三态门控——上游收起 `data-rightbar-collapsed` 时保持隐藏、轨迹事件详情面板整宽覆盖、触控目标加大、代码块横向滚动、设置弹窗单列化、消息页高度链锁死内部滚动、token/耗时统计条自动折行完整显示、悬浮提示气泡弹出 2.5 秒后自动消失）。会话页输入座钉成固定浮层，消息流按座的实测高度动态缩短滚动区（独立样式规则不会被 React 重渲染抹掉；座长高时把仍贴底的读者带到新底部，上翻读历史的不动），对话末尾不会被输入框盖住
- **侧栏非常驻**：左侧 rail 默认隐藏，左上角悬浮按钮或屏幕左缘右滑呼出覆盖式抽屉，点遮罩、抽屉上左滑或选中会话自动收起。开合各有 200ms 过渡：**收起时先把抽屉滑出屏幕、动画结束才真正收起 dsh 侧栏**——顺序反过来会让侧栏内容在仍可见的面板里先重排成图标栏，收起动画看起来是碎的
- **DeepSeek 风格**：启动屏/安装向导/设置页均为 DeepSeek 品牌风格（品牌蓝 #4D6BFE、圆角卡片）
- **前台服务保活**：容器由前台服务持有，通知栏可查看状态/停止；Web 服务先启动，SSH 的 openssh 安装/启动在后台线程异步进行（写独立的 `dsh-sshd.log`），不拖慢首次进界面
- **插件自愈**：老版本 dsh 插件加载失败会输出 `failed to import loader entry <id> (<pkg>)`（0.4.0 新版 loader 改为直接 `logger.error(error)` 原生错误文案，不匹配该旧正则、也不会误隔离正常插件）。服务只对精确匹配旧格式的包名执行隔离：把这个用户插件从 profile 的 `dsh.profile.bundles` 临时摘掉再重启，保证界面能起来；插件文件保留，之后用 `dsh plugin --profile web add <兼容版本>` 重装即会重新入列。设置页的「添加插件」支持绝对路径，可直接装共享目录里的本地 tarball（如 `/home/dsh/shared/dsh-cmdgo-provider-0.4.0.tgz`）
- **浏览器 token 鉴权（对齐 0.4.0 BrowserLoginLedger）**：`dsh web` 以 `--no-open` 启动并打印 `http://127.0.0.1:<port>/?token=...`。App **优先用 token URL 做 303 交换**（不跟随重定向，读取 `Set-Cookie`，让服务端登记登录账本并下发正式 Cookie），并验证携带该 Cookie 的根路径返回 HTTP 200 后才加载干净根路径；只有拿不到 token URL（或交换长期未成功）时才回退 `CookieMinter` 用持久密钥自签（payload 补 `deviceKind:"browser"`）。`loadMainUrl` 全程在后台线程，避免撞上插件树装配期的 401/连接失败
- **版本更新链接（#25）**：启动时读 GitHub `releases/latest` JSON，下载 URL 按顺序选：① 名为 `dsh-mobile.apk` 资产的 `browser_download_url` → ② `.apk` 资产（优先 `dsh-mobile-` 前缀）的 `browser_download_url` → ③ release 的 `html_url` → ④ 常量 `releases/latest` 页面；绝不拼硬编码 `/releases/latest/download/` 地址，也不会因 JSON 嵌套截断选错资产
- **横竖屏不丢状态**：MainActivity `configChanges` 覆盖 `orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden`，旋转时 `onConfigurationChanged` 只 `requestLayout()` 并在 300ms 后重注入样式/脚本，不重载 WebView
- **容器 SSH**：openssh-server 随服务自启（仅监听 127.0.0.1:8022），本机终端/Termux 直接 `ssh dsh@127.0.0.1 -p 8022`（普通用户 dsh，登录 PATH 带 node/npm；root 同密码也可登），电脑走 `adb forward`；密码首次自动生成，设置页可查看/复制/改端口
- **命令沙箱已禁用**：容器启动时钉死 `DSH_PERMISSION_MODE=danger-full-access`（proot 里 bwrap/Landlock 基本不可用，workspace-write 会报 SANDBOX_UNAVAILABLE）；dsh 的 bash/文件写入不设围栏、不逐条询问。会话里仍可手动切回 workspace-write/read-only，但沙箱 runner 不可用时受限命令会失败
- **本仓库补丁包（harness overlay）**：APK 携带 `assets/harness-overlay/`（由 `dsh-mobile/tools/build-harness-overlay.mjs` 导出，当前包 `@deepseek-ai/dsh-util-file-operations`，目标 `@deepseek-ai/dsh@0.4.0-rc.2`）。展开到同级全新临时目录，文件/目录一律以 `AssetManager.open()` 能否打开区分（兼容部分 ROM `list()` 返回 `[""]`/`[]` 的怪癖），校验非空 `manifest.tsv` 与 `harness-version.txt` 后干净替换正式目录；安装时展开失败会清理重试一次，仍失败直接让安装报错返回失败可重试，绝不静默跳过。包查找覆盖 `opt/node/lib/node_modules`、`usr/local/lib/node_modules`、`usr/lib/node_modules` 下有限深度（≤6 层）内 `package.json` 名称精确匹配的顶层/嵌套副本（去重），仅版本等于清单版本的副本会被覆盖，陈旧异版本副本绝不动。安装器与服务对齐逻辑：只要已装版本不等于 `targetVersion()`（缺失回退常量 `0.4.0-rc.2`）或任一常见路径的 dsh bin 不存在，就 `npm install -g @deepseek-ai/dsh@<target>` 对齐；服务每个进程只尝试一次（`alignAttempted` 初值 false），失败记日志后继续做覆盖层 sha256 哈希自愈。仅当版本确实一致且 bin 存在才打印「已安装且版本一致」

## 使用

1. 安装 APK，首次启动进入安装向导，等待下载安装完成
2. 自动进入 Web 界面（127.0.0.1:3080），按引导配置 API key 即可使用
3. 需要 SD 卡映射：设置 → 开启「所有文件访问权限」→ 选择外置 SD 目录 → 重启服务
4. 容器内访问宿主机文件：`/mnt/sd`（外置 SD）、`/mnt/shared`（共享存储 dsh-shared）；工作目录 `/home/dsh` 下的 `sd/` 与 `shared/` 是同样两个入口
5. 划卡清任务后服务被杀是 OEM 行为：到 设置 → 后台保活 里把「忽略电池优化」加入白名单，并按引导开「自启动/允许后台活动」（荣耀/MagicOS 必须），可大幅降低被杀概率
6. 注意：v1.0.7 起 dsh 的 HOME 从 /root 迁到 /home/dsh，升级后需重新填一次 API key
7. 升级 APK 不需要重装容器：服务启动时会先确保 Node.js 满足 `^24.22.3 || >=26.13.1`，再把容器内 dsh 对齐到补丁包目标版本（每个服务进程尝试一次，需要联网），并按哈希覆盖补丁包；进度与结果写在 `dsh-web.log`。
8. 需要换发行版：设置 → 系统发行版 → 选 Ubuntu 22.04 / Fedora 43 / Alpine 3.24；已有容器会提示「切换发行版需要清空现有容器并重新安装」，确认后自动停服务、清空 rootfs 并进入安装向导。手动改过的自定义 rootfs URL 在切换发行版时不会被默认 URL 覆盖。

## 构建

环境：JDK 17+（本机验证用 JDK 21）、Android SDK 36（`platforms;android-36`、`build-tools;36.0.0`）、Gradle 9.5+（自带 wrapper）。

```bash
./gradlew :app:assembleRelease
# 输出 app/build/outputs/apk/release/app-release.apk
```

注意：aarch64 Linux 主机（Google 只发布 x86_64 aapt2）需要 box64，构建时传 `./gradlew -Pandroid.aapt2FromMavenOverride=$PWD/tools/aapt2`（包装脚本会从 `ANDROID_HOME` 或 `local.properties` 的 sdk.dir 找 SDK）；x86_64 主机与 CI 直接构建即可。JDK 17+ 用环境默认（如需指定请自行在 gradle.properties 加 `org.gradle.java.home`）。签名配置在 `app/build.gradle.kts`（自带调试级 keystore，正式发布请更换）。

## 门禁（改接口层或合并上游后都要跑）

三道都在 `dsh-mobile/tools/`，离线、不依赖设备：

```bash
node dsh-mobile/tools/verify-tool-scripts.mjs       # 工具脚本语法
node dsh-mobile/tools/verify-injected-selectors.mjs # 注入选择器是否仍命中新 DOM
node dsh-mobile/tools/verify-mobile-ui.mjs          # 输入座留白 / 抽屉开合动画（真实资源 + Playwright）
```

`verify-mobile-ui.mjs` 用 Playwright 加载**真实**的 `mobile.css`/`inject.js`，需要一份浏览器：
`DSH_VERIFY_BROWSER=<可执行文件路径>` 指定；在 proot 容器里以 root 跑 chromium 会被
SIGTRAP 掉（`Trace/breakpoint trap`），换成 `su nobody -c …` 之类的非 root 用户可解。
它覆盖七组行为：容器重建后滚动区外边距仍补偿输入座（#14）、**冷启动落在隐藏的 0 高输入座上时
补偿要能自愈且消息流保持贴底**（#16）、**消息流已稳定后输入座才长高（如「已暂停的目标」条
挂载）时，贴底的读者要被带到新底部、上翻读历史的读者不能被拽回**（#16 随访）、上游类名变更后
稳定属性仍同时驱动输入座定位与补偿（#16）、横屏会清除手机版补偿并恢复原生 sticky 座、侧栏内折叠的工作区不会导致整个抽屉自动收起（#18）、
抽屉退出有过渡且 dsh 收起只发生在面板离屏之后（#15）。测试页按上游真实结构写：输入座是
`[data-conversation-scroll]` 的**子节点**（不是兄弟），否则 `closest()` 与子节点顺序全错。

改了被覆盖的 harness 包（`dsh-mobile/tools/build-harness-overlay.mjs` 里的 `OVERLAY_PACKAGES`）之后，先 `pnpm run build:lib:host`，再 `node dsh-mobile/tools/build-harness-overlay.mjs` 重新导出 `app/src/main/assets/harness-overlay/`；再 `node dsh-mobile/tools/verify-harness-overlay.mjs`（需要 PATH 上有 `javac`）验证覆盖逻辑与资产哈希（包名/路径从 `manifest.tsv` 动态读取，覆盖 hoisted/nested/深嵌套/`/usr/local`/`/usr` 前缀、异版本陈旧副本不动、Android `list()` 怪癖下重复展开逐字节一致）。

Java 后端纯 JDK 离线门禁（#22 / #25 / #24 / OCI 解压）：

```bash
node dsh-mobile/tools/verify-java-backend.mjs
```

它直接用 `javac`/`java` 编译 `MiniJson`、`ReleaseAssetPicker`、`DistroSpec`、`WorkspaceEnv`、`RootfsExtractor` 并跑 `BackendCheck`（commons-compress/xz jar 从本地 Gradle 缓存或 `GRADLE_HOME/lib` 自动寻找），断言 xdg-user-dir 内容与可执行位、三类更新链接优先级、三发行版 URL/包管理/openssh/用户创建命令映射，并用 Python 生成的合成双层 OCI tar.xz 实测解包出 rootfs 文件（含 whiteout、链接、`..` 防穿越与临时目录清理）。

## 发行版构建（APK 发布）

仓库新增 `.github/workflows/dsh-mobile-release.yml`（不影响根目录现有 `release.yml`，后者只监听分支 push/PR 与普通 `workflow_dispatch`）：

- 触发：`workflow_dispatch`（必填 input `tag`）或推送 `mobile-v*` tag。
- 环境：JDK 17 Temurin，sdkmanager 安装 `platforms;android-36`、`build-tools;36.0.0`。
- 步骤：先跑 `verify-tool-scripts.mjs`、`verify-injected-selectors.mjs`、`verify-harness-overlay.mjs` 离线门禁 → `./gradlew :app:assembleRelease` → `verify-java-backend.mjs`（Gradle 缓存已含 commons-compress/xz）→ 用 `gh release create/upload --clobber` 上传 **`dsh-mobile-<versionName>.apk` 与固定名 `dsh-mobile.apk`** 两份资产（老版本 App 硬编码的 `latest/download/dsh-mobile.apk` 链接因此也能下到新包）。

当前 `versionCode = 45`、`versionName = "1.0.44"`。

## 结构

- `BootstrapInstaller` — 按 `DistroSpec` 下载/解压 rootfs（普通 tar.gz/xz 与 OCI 走 `RootfsExtractor`）、proot（Termux deb）、Node.js（官方 tar 或 Alpine apk），容器内 `npm i -g @deepseek-ai/dsh@<target>`，随后应用 harness 补丁包；覆盖层展开重试失败直接抛 IOException 报安装失败
- `DistroSpec` / `RootfsExtractor` — Ubuntu/Fedora/Alpine 命令与默认镜像映射、OCI 布局解析与 tar 合并（纯 Java，离线可测）
- `WorkspaceEnv` / `ReleaseAssetPicker` / `MiniJson` — 默认工作区与 `xdg-user-dir` 配置、GitHub release 下载资产挑选（纯 `java.*`）
- `HarnessOverlay` + `HarnessOverlayAssets` — 把 APK 内 `assets/harness-overlay/` 的补丁包覆盖到容器内的 harness 安装目录（按版本 + sha256 校验，纯 java.io 实现，可用 `dsh-mobile/tools/verify-harness-overlay.mjs` 在主机上跑回归）
- `NodePtyFixer` — 老容器残留 node-pty 有限深度查找与自检重建；0.4.0 无 node-pty 时 `needsFix=false`
- `ProotRunner` — 组装 proot 命令（bind /dev /proc /sys /tmp /mnt/sd /mnt/shared）启动 `dsh web`
- `HarnessService` — 前台服务持有容器进程，退出自动重启（上限 5 次）
- `MainActivity` + `MobileUiInjector` — WebView + 注入 `assets/mobile.css` / `assets/inject.js`
- `SettingsActivity` — 系统发行版选择（含切换清空确认）、SD 映射、端口、下载镜像、日志、重置
