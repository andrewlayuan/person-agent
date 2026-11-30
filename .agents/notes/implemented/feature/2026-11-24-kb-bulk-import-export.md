# Agent Note: 知识库批量导入与导出整库

Status: implemented

## 问题

知识库原先只能一个一个上传，每传一个都要弹一次「归类」。用户手头的资料往往已经按文件夹整理好，一个个传既慢，又丢了原来的目录结构。另一方面，资料放进来之后没有办法整体带走：Wiki 有自己的导出，知识库本身没有。

## 决策

### 批量导入

**前端负责预检和调度**（[`apps/server/public/kb.js`](../../../../apps/server/public/kb.js)）。入口有三个：「导入文件夹」（`webkitdirectory`）、把文件或文件夹拖进页面（`webkitGetAsEntry` 递归读取）、「上传」时多选。

- 预检时跳过这些文件：隐藏文件或目录、`__MACOSX`、`Thumbs.db`、不支持的扩展名（支持列表直接读 `#kb-file` 的 `accept`，不另存一份）、超过 10MB 的、空文件。
- 查重：目标目录里已有同名且同大小的上传条目，默认跳过，可以勾选「仍然导入」。列表最多取 2000 条（c576529），保证能看到目录里的全部条目。
- 一批最多 500 个（`KB_IMPORT_MAX`），开始前先弹摘要，用户确认后才上传。
- 上传仍走单文件的 `POST /api/kb/uploads`，浏览器同时传 3 个（`IMPORT_CONC`）。处理状态每 2 秒轮询一次 `GET /api/kb/docs?ids=…`（一次最多 100 个）。批量模式下不弹目录建议。
- 进度面板可以「停止」还没开始的上传。「重试失败的」只重传还没进库（`docId == null`）的条目（f100f41）；已经进库但提取失败的，提示用户先删除再导入。上传过程中离开页面，会弹出 `beforeunload` 提醒。

**服务端自己清洗目录路径**（[`packs/kb/folders.ts`](../../../../packs/kb/folders.ts) `ensureFolders`，接口 `POST /api/kb/folders/ensure`，最多 500 条路径、每条 400 字以内）。

- 整批在一个事务里完成。每段先清洗：控制字符和反斜杠换成空格，合并空白，截到 40 字，`.` 和 `..` 视为空段。清洗后再交给 `cleanName`。同名目录复用。
- 超过 5 层的部分不再新建，文件放在第 5 层。目录总数到 200 个时停止新建，后面的路径映射到已经建好的最深一层，并返回 `capped: true`。
- 映射表用 `Object.create(null)`（f100f41），目录名叫 `constructor`、`toString` 时也不会被误判为已经处理过。

### 导出整库

`GET /api/kb/export` 下载 `tianshu-kb-YYYYMMDD.zip`（[`packs/kb/export.ts`](../../../../packs/kb/export.ts) `exportKb`，复用 Wiki 的 `ZipWriter`）。

- 导出前先调用 `refreshStale`。zip 里按目录树还原文件夹，未归类的条目放在根目录。
- 上传条目只导出原文件。原文件缺失时改为导出正文 `.md`，清单里注明「原文件缺失，已导出正文」。
- 笔记、评审、资讯导出为以 `# 标题` 开头的 Markdown。评审和资讯的正文用 `sourceText()` 现取，因为这两类条目本来就不存正文；来源已删除的只留标题。
- 文件名和目录段都经过 `safeName`：去掉 `\/:*?"<>|`、控制字符和格式字符，去掉首尾的点和空白，Windows 保留名前加 `_`，最长 80 码点并保留扩展名。同一目录下重名的（不区分大小写）依次编号为 `名称 (2)`。
- `清单.csv`：UTF-8 BOM，字段按 RFC 4180 转义；以 `= + - @`、制表符或回车开头的字段前加 `'`，防止公式注入。
- 先写到临时文件 `data/kb-export/`，累计超过 1.5GB（`EXPORT_MAX`）就中止并删掉临时文件，返回 413。写完后用 `stream.pipeline` 发送，连接关闭时删除临时文件；服务启动时清空这个目录（f100f41）。
- 导出不含 Wiki。

## 备选方案

**批量导入时直接用 `cleanName` 校验每段目录名。** `cleanName` 遇到非法名称直接返回 400，一个怪名字就会让整批失败。所以批量导入先清洗、再校验（spec 3.2）。

**「重试失败的」把所有失败条目都重传一遍。** 这是 f100f41 之前的做法：已经入库、只是提取失败的条目会被再传一份，产生重复。现在只重传没进库的。

**导出上传条目时连提取的正文一起附上。** spec 没有采用：正文由原文件就能得到，附上会让体积翻倍（spec 4.2）。

**按文件夹导出。** 本期不做。生产数据约 1MB，离 1.5GB 上限很远；真超过时，提示用户先删掉大文件（spec 4.3、第 7 节）。

**zip 包导入、网页链接批量抓取、导出包回导。** spec 列为本期不做，没有写原因（第 7 节）。

## 影响

- 上传接口和每个文件的检查（大小、类型、总量）都没变，批量导入只是前端调度加一个建目录接口；服务端不信任前端传来的路径，自己清洗。
- 预检和查重都在浏览器里做，依赖 `webkitRelativePath` 和 `webkitGetAsEntry`；同名同大小但内容不同的文件，会被当作重复。
- 导出包可以直接在 Windows 或 macOS 上解压，不会互相覆盖；但它不能导回来，Wiki 页面也要另外导出。
- 导出是同步生成整个 zip 再发送，数据量大时会占用临时磁盘，所以上限设在 1.5GB。

## 来源

- spec：[2026-11-24-kb-expand-import-export-design.md](../../../../docs/superpowers/specs/2026-11-24-kb-expand-import-export-design.md) 第 3、4、5、7 节；计划：[2026-11-24-kb-expand-import-export.md](../../../../docs/superpowers/plans/2026-11-24-kb-expand-import-export.md)
- 提交：1dd2f06、d1a6b32、b594635、dd272aa、f100f41、c576529
- 代码：`packs/kb/folders.ts`（`ensureFolders`、`cleanSeg`）、`packs/kb/export.ts`（`exportKb`、`safeName`、`csvField`、`EXPORT_MAX`）、`apps/server/kb-api.ts`（`/folders/ensure`、`?ids=`、`sendExport`）、`apps/server/public/kb.js`（`KB_IMPORT_MAX`、`IMPORT_CONC`）、`apps/server/main.ts`（启动时清理 `kb-export`）
- 相关记录：[树状知识库](2026-11-12-tree-knowledge-base.md)
