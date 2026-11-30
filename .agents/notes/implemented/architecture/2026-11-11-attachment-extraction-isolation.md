# Agent Note: 附件文字提取：按内容识别类型，解析不可信文件时限时、限量、隔离

Status: implemented

## 问题

附件的内容完全由用户控制，可能出现这些情况：

- 扩展名是伪装的，或者是压缩炸弹。
- XML 被刻意构造成让正则大量回溯。
- 旧版 Office 文件带宏或外部链接。
- PDF 是没有文字层的扫描件，或者文本不是 UTF-8 编码。

解析在 Web 服务进程里进行，只要有一个文件卡住或耗尽内存，整个服务都会被拖垮。另外，项目约定不引入第三方依赖。

## 决策

提取逻辑在 [`packs/pm/extract.ts`](../../../../packs/pm/extract.ts)、[`ingest.ts`](../../../../packs/pm/ingest.ts)、[`zip.ts`](../../../../packs/pm/zip.ts)、[`ole.ts`](../../../../packs/pm/ole.ts)、[`convert.ts`](../../../../packs/pm/convert.ts)、[`html.ts`](../../../../packs/pm/html.ts)，产品顾问附件和知识库共用。

- **按内容识别类型**（`detectType`）：
  - 先看文件头：png、jpeg、gif、webp、pdf、rtf。
  - OLE 复合文档按根目录的流名区分 doc、xls、ppt；带 `EncryptedPackage` 流时报「有密码保护」。
  - ZIP 按包内条目区分 docx、xlsx、pptx，或按 `mimetype` 识别 ODF；manifest 里有 `encryption-data` 时报加密。
  - 扩展名只用于文本类（txt、md、csv、tsv、json、log、yaml、xml）和 HTML。扩展名不属于文本类时，也会按内容识别 HTML。
  - 浏览器声明的类型一律不信。
- **文本编码**（`decodeText`）：带 UTF-16 BOM 的按 UTF-16 解码；否则先严格按 UTF-8，失败再严格按 GB18030。含 NUL 字节或都解不开时，上传时就返回 415「请另存为 UTF-8 文本」（`checkText`）。
- **ZIP**（`openZip`）：只在内存里读，不写盘。中央目录条目最多 2000 个。ZIP64、加密条目、压缩方式不是 0 或 8、条目名是绝对路径或含 `..`，一律拒绝。解压时用 `maxOutputLength` 限制单个条目 20MB、合计 50MB。
- **Office 和 HTML 在 worker 里解析**（`extractOffice`，bf60f2d）：
  - docx、xlsx、pptx、html 在 [`office-worker.ts`](../../../../packs/pm/office-worker.ts) 里解析，堆上限 512MB。20 秒（`OFFICE_TIMEOUT_MS`）内没完成就终止 worker，报 422「文件损坏或结构不支持」。
  - xlsx 按 workbook 和 rels 确定工作表顺序。主命名空间带前缀（如 `<x:row>`）时先去掉前缀；日期格式的单元格转成日期（34dfa36）。每个工作表最多读 5000 行、50 列，所有工作表合计最多 15 万字。
  - 提取结果为空时，一律判为失败「未提取到文字内容」。
- **旧版 Office、RTF、ODF**（`convertLegacy`，82177a2）：先用 LibreOffice 转成 docx、xlsx 或 pptx，再走上面的提取流程。
  - 每次转换使用一次性的临时目录和配置：禁用宏、不更新外部链接、打开时不重算公式。
  - 子进程只拿到最小的环境变量，不含密钥；放在独立进程组里运行，超过 60 秒整组 SIGKILL。
  - 全局串行转换；转换结果超过 50MB 视为失败。
- **PDF**（`extractPdf`）：
  - 用 `execFile` 调用 `pdftotext`，不经过 shell。最多读 200 页，限时 20 秒，输出上限 2MB。
  - 文字层去掉空白后不足 20 字时，改走 OCR（682740b）：`pdftoppm` 把前 20 页渲染成 200dpi 灰度 PNG，再逐页调用 `tesseract -l chi_sim+eng`。单页限时 30 秒，总预算 2 分钟，超时就只用已识别的页并在末尾注明。
  - OCR 结果会去掉汉字之间多余的空格，开头注明内容由 OCR 识别、可能有错字。临时目录用完总会删除。
- **下载**（bf60f2d）：
  - [`apps/server/http.ts`](../../../../apps/server/http.ts) 的 `contentDisposition` 按 RFC 5987 输出 `filename*=UTF-8''…`，并额外编码 `encodeURIComponent` 不处理的 `' ( ) *`。ASCII 兜底文件名固定为 `file`。
  - 图片以 inline 返回，其他文件以 attachment 返回，响应都带 `Content-Security-Policy: default-src 'none'; sandbox`。

## 备选方案

**在主线程直接调用 Office 提取。** 这是 e97bf6b 的初版做法，bf60f2d 改成了 worker 加限时。代码注释给出了原因：正则遇到构造出来的未闭合标签时耗时是平方级，放在主线程会卡住整个服务。

**非 UTF-8 文本先收下，等后台提取时再报失败。** 这是 bf60f2d 之前的行为。现在改为上传时就返回 415，用户当场就知道要换编码另存。

**只接受严格 UTF-8 编码的文本。** 这是附件 spec 4.2 的规则。82177a2 增加了 UTF-16 BOM 和 GB18030 兜底，GBK 文本不再被拒。

**旧版 doc/xls/ppt 直接拒收，提示另存为 docx/xlsx/pptx。** 这是附件 spec 4.2 的规则，spec 也把旧版 Office 列为不在本期范围。82177a2 改为在加固过的 LibreOffice 里转换后再提取。

**扫描版 PDF 只提示「请截图上传」。** 这是附件 spec 4.3 和 a107b31 的做法，682740b 改为用 tesseract 识别前 20 页。

**引入 npm 解析库。** 附件 spec 明确不引入 npm 依赖，docx、xlsx、pptx 用 `node:zlib` 自行解析，与项目「不引入第三方依赖」的约定一致。

**`filename*` 直接使用 `encodeURIComponent` 的结果。** 这是 9b5e548 的初版写法。`encodeURIComponent` 不编码 `' ( ) *`，不符合 RFC 5987，bf60f2d 补上了这几个字符的编码。

## 影响

收益：畸形文件或恶意文件最多拖住一个 worker 或子进程，超时后就被终止，服务主线程不受影响；整个提取流程不依赖 npm 包；常见的中文办公文件（GBK 文本、旧版 Office、WPS、扫描版 PDF）都能读出文字。

代价：
- 依赖系统包 poppler-utils、tesseract（及 chi_sim 语言包）和 LibreOffice，缺了哪个，对应格式就会报错并提示安装。
- LibreOffice 全局串行转换，多个旧格式文件要排队。
- OCR 只识别前 20 页，结果可能有错字。
- 自己写的解析只提取文字，不保留格式，也不提取文档里的图片。
- 每个 Office 文件都要启动一个 worker，有额外开销。

## 来源

- spec：[2026-11-11-pm-attachments-design.md](../../../../docs/superpowers/specs/2026-11-11-pm-attachments-design.md) 第 2、4 节
- 提交：8dfc008、c7dbd85、a107b31、e97bf6b、9b5e548、bf60f2d、34dfa36、682740b、82177a2
- 代码：`packs/pm/extract.ts`（`detectType`、`decodeText`、`extractXlsx`、`extractOffice`、`extractPdf`、`ocrPdf`）；`packs/pm/zip.ts` 的 `openZip`；`packs/pm/convert.ts` 的 `convertLegacy`、`realRun`；`packs/pm/ingest.ts` 的 `checkText`、`extractFileText`；`apps/server/http.ts` 的 `contentDisposition`
