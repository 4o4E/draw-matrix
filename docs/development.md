# 开发与交付

## 改动入口

一个 Fastify 进程提供已构建的 React 页面、`/api` 和受保护的 `/media`，并执行 SQLite 队列；前端开发服务器不是第二个后端。前后端各自有 npm 清单和锁文件，从仓库根目录用 `npm --prefix` 指定目标。

| 任务 | 从这里开始 |
| --- | --- |
| 表格、素材和预览 | [矩阵入口](../source/web/src/main.tsx)、[素材表单](../source/web/src/asset-form.tsx)、[预览](../source/web/src/picture-viewer.tsx)。沿用现有 shadcn/ui、Radix 和 Lightbox 组件。 |
| 生成设置与上下文 | [生成设置](../source/web/src/generation-settings.tsx)、[共享上下文](../source/web/src/request-context.tsx)、[模板编译](../source/server/composition.mjs)。修改共享接口要同步 [TS 声明](../source/server/composition.d.mts)。 |
| 队列、快照与持久化 | [后端应用](../source/server/app.mjs)：`createApp`、提交/重试、任务恢复、媒体清理；[素材与角色导出](../source/server/library.mjs)。 |
| 上游与媒体处理 | [New API](../source/server/newapi.mjs)、[方舟](../source/server/seedance.mjs)、[静态输入缩放](../source/server/input-images.mjs)、[FFmpeg 视频处理](../source/server/video-media.mjs)。 |
| 登录与配置 | [鉴权](../source/server/access.mjs)、[启动入口](../source/server/start.mjs)、[环境变量示例](../.env.example)、[Compose](../compose.yaml)。 |

`data/` 是持久化单元：SQLite 存素材、标签、任务和结果关联；`media/` 存原图、发送副本与成品；`prompt.txt` 保存自定义全局词。备份和迁移应停服务复制整个目录。运行中的 SQLite 可能还有 WAL 文件，不能只拿一个数据库文件替代整库备份。

## 验证改动

- 环境：Node.js 22.20+；首次安装 `npm ci --prefix source/server` 和 `npm ci --prefix source/web`。视频相关测试需 `ffmpeg`（含 `libx264`）及 `ffprobe` 在 PATH。
- 需要前端热更新时，先准备隔离后端，再运行 `npm --prefix source/web run dev`。Vite 在 `127.0.0.1:4199`，默认把 `/api`、`/media` 和 `/thumb` 代理到 `127.0.0.1:4198`；若 4198 是实际图库，使用临时端口提供构建后的页面做验收。
- 前端：`npm --prefix source/web run build` 做类型检查及生产构建。交互改动还需打开实际页面。桌面验证滚轮、按钮及预览；移动端验证单列选择、触摸滑动和长上下文滚到底，不只缩放桌面窗口。
- 后端：从根目录运行相关用例，例如 `node --test --test-name-pattern="Seedance|Flash 显式" source/server/matrix.test.mjs`。[测试夹具](../source/server/matrix.test.mjs) 用临时 SQLite、独立媒体目录及注入的上游请求。浏览器验收也用 `createApp` 的 `directory`、`dist`、`loginToken` 和独立端口，不碰实际图库或产生费用。
- 缓存：同一 `LOGIN_TOKEN` 派生稳定的浏览器凭据，不设服务端会话。媒体地址不变，成功响应按 Cookie 私有缓存 7 天，表格和队列实时读取。验收跨重启缓存时保留浏览器和地址、换服务进程，看图片实际网络传输量，而不是看页面是否重新渲染。

## 配置与发布的易错点

- 本机从根目录 `.env` 读取配置，登录 Token 与并发数在启动时读取。容器只读环境变量，Compose 只传列出的项；新增配置应同步示例和 Compose。保留 `./data:/app/data` 短挂载、镜像默认用户和回环端口，配置变化后重建容器。
- [发布工作流](../.github/workflows/release.yml) 仅由 `vX.Y.Z` tag 触发。先测试、构建网页并发布可运行 ZIP；镜像任务下载同一 Release 附件、校验 SHA-256 后构建 `linux/amd64` 和 `linux/arm64`。新增运行时模块或 worker 时检查 ZIP 的显式打包清单，工作区能启动不代表发行包完整。
- 发布完成以正式 ZIP 可下载、校验通过、GHCR 版本标签有双架构为准；若是最新正式版，`latest` 应指向相同清单。是否部署到运行实例是另一项操作。
