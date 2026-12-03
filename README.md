# 把回忆藏进一树星光 — 部署说明（含中国大陆可打开的自托管版本）

本仓库根目录就是一个可以直接当静态网站上传的“去墙版”。原来的站点依赖 4 个大陆无法访问的地址，现在全部改为本地自托管，GitHub Pages 和 Cloudflare Pages 用的是同一份代码。

## 改了什么

| 原来 | 现在 | 原因 |
| --- | --- | --- |
| `fonts.googleapis.com` / `fonts.gstatic.com` | `assets/fonts/*.woff2` + 页面内 `@font-face` | Google 在大陆不可达，字体会一直等到超时 |
| `cdn.jsdelivr.net/npm/three@0.160.0` | `vendor/three/three.module.js` + `postprocessing/` + `shaders/` | CDN 时通时不通，且首屏白屏 |
| `cdn.jsdelivr.net/.../tasks-vision@0.10.3` | `vendor/mediapipe/vision_bundle.mjs` + `wasm/` | 手势识别必须的运行时 |
| `storage.googleapis.com/.../hand_landmarker.task` | `vendor/mediapipe/hand_landmarker.task` | Google 存储在大陆被墙，手势模型永远下载不下来 |

没改动的：Supabase 后端（`SB_URL` / anon key）、3D 场景、送礼与回信流程、PWA。自托管后 `sw.js` 会把本地资源一起缓存，第二次打开基本是秒开。

> 唯一还没搬走的是 Supabase（`*.supabase.co`）。它在大陆多数时候能连，但速度一般，照片多时可能加载偏慢。如果朋友反馈“树出来了但照片不显示”，再考虑把图片迁到腾讯云 COS 或云开发存储。

## 部署 A：Cloudflare Pages（免费，5 分钟，先验证能不能开）

1. 代码已经在 GitHub 仓库 `Arima25/memory-star-tree` 的根目录（`main` 分支），不需要再放子目录。
2. Cloudflare 控制台 → Workers & Pages → Create → Pages → Connect to Git → 选这个仓库。
3. 构建设置：Framework preset = `None`，Build command 留空，**Build output directory 留空（即仓库根目录）**。
4. 发布后得到 `https://<项目名>.pages.dev`，用手机 4G（关梯子）打开验证。

优点：零成本、改代码自动发布。缺点：`*.pages.dev` 在大陆多数地区能开，但高峰期偶尔慢，不是 100% 保证。

## 部署 B：腾讯云 COS 香港地域 + 自己的域名（最稳，赶圣诞推荐）

香港地域不要求 ICP 备案，大陆直连延迟低。

1. 买一个便宜域名（`.top` / `.xyz`，几十块一年，阿里云/腾讯云/Namesilo 都行）。
2. 腾讯云 COS → 创建存储桶，**地域选“中国香港”**，访问权限“公有读私有写”。
3. 存储桶 → 基础配置 → 开启「静态网站」：索引文档 `index.html`，错误文档 `index.html`。
4. 把仓库根目录里的 `index.html`、`sw.js`、`manifest.webmanifest`、`icon.svg`、`assets/`、`vendor/` 上传到桶根目录（保持目录结构）。
5. 存储桶 → 域名管理 → 添加自定义域名，按提示给域名加 CNAME 解析；开启 HTTPS（可申请免费证书）。
6. 用域名访问验证。COS 的默认域名会强制下载 HTML，**必须绑自定义域名**才能正常打开页面。

## 已经发出去的礼物怎么办

不用重新生成。礼物数据（照片、名字、信）都在 Supabase 里，链接只带 `#g=<编号>`。把旧链接的域名部分换掉即可，例如：

```
https://arima25.github.io/memory-star-tree/index.html#g=4XPKM8HJ...
                    ↓
https://<新域名>/#g=4XPKM8HJ...
```

回信链接同理，`#r=<编号>.<密钥>` 原样保留。

## 本地预览

```
python -m http.server 8765
# 打开 http://127.0.0.1:8765/
```

`file://` 直接双击打不开——手势识别需要 https 或 localhost。
