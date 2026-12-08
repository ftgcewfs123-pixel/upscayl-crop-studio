# Upscayl 裁切工作室 / Upscayl Crop Studio

在官方 **Upscayl v2.15.1**（稳定标签，非预发布；提交 `5100d8df6a15068c6fd3607d010046c5c9a5ac2b`）源码上的二次开发版本。技术栈保持不变：Electron、Next.js / React、`upscayl-bin`（Real-ESRGAN ncnn-vulkan）以及随包分发的模型。

本程序是 [Upscayl](https://github.com/upscayl/upscayl) 的修改版，遵循 **AGPL-3.0**。修改说明见 [NOTICE](NOTICE)。上游 README 保留在 [docs/upstream-README.md](docs/upstream-README.md)。模型与 Real-ESRGAN 的许可见 [Real-ESRGAN_LICENSE.txt](Real-ESRGAN_LICENSE.txt)，本仓库不重新许可这些模型，也不再复制一份模型文件。

## 和官方 Upscayl 并存

| | 官方 Upscayl | 本工作室 |
| --- | --- | --- |
| 产品名 | Upscayl | Upscayl Crop Studio / Upscayl 裁切工作室 |
| appId | `org.upscayl.Upscayl` | `org.upscayl.CropStudio` |
| Windows 可执行文件 | Upscayl | `UpscaylCropStudio.exe` |

默认界面为简体中文，工具栏可切回 English。经典批量放大界面仍在应用内的「经典批量放大」。

## 裁切

选区画在图像像素坐标上，缩放、平移之后仍然对齐原图。矩形、方形、椭圆、圆形、自由套索和多边形套索都按**形状本身**裁切，而不是外接矩形：选区外 alpha 为 0，半透明边缘按覆盖率缩放原 alpha（直通 alpha，不把 RGB 预乘第二次）。原图文件不会被改写。

三条路径可以任选，放大不是必经步骤：

1. 导入 → 放大整图 → 在放大结果上裁切 → 导出 PNG
2. 导入 → 裁切 → 单张或批量放大素材 → 导出
3. 导入 → 裁切 → 按原分辨率导出

带透明通道的 PNG 不会直接丢给 `upscayl-bin`（该程序按 RGB 读图，透明会被合成掉，通常变成黑色）。工作室会先把颜色渗进透明区域，再用与官方单图放大相同的参数放大 RGB，alpha 用 Mitchell 缩放到结果尺寸后合回直通 PNG。不透明图片、以及选择 JPG 时，仍然直接调用原来的参数构建函数。JPG 会提示透明将丢失。

自动分离只根据 alpha 连通域生成选区，不改手动套索的数据。错误的块可以删掉再用套索重画。

## 开发

```bash
npm install
npm test
npm run dev
```

Windows x64 安装包（NSIS）和便携 ZIP：

```bash
npm run dist:win
```

产物在 `dist/`。推送 `v*` 标签时，GitHub Actions 会在 Windows 上构建这两种包，并连同自动附带的源码包发布 Release。发布说明使用 `docs/发布说明.md`。

测试报告： [docs/测试报告.md](docs/测试报告.md)。

CI 和本开发环境都没有 NVIDIA GPU，因此没有在 RTX 上跑通真实的 Vulkan 放大。报告里有一份给 Windows（例如 RTX 4060 Ti、16 GB 内存）的手工核对清单。
