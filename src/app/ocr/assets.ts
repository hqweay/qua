/**
 * OCR worker 要取的**静态文件地址**：模型／字典随 `public/` 走，ORT 运行时由构建复制。
 *
 * 两种宿主两条前缀：
 *   · dev：页面在 `http://127.0.0.1:5180`，worker 也从这里取（`public/ocr/` 与
 *     `vite.config.ts` 的 `/ocr-ort/` 中间件）；
 *   · 构建：页面在 `file://`，worker 落在 `dist/assets/`，`../ocr/` 与 `../ocr-ort/`
 *     正好指回 `dist/` 下的两份目录。
 *
 * ⚠️ ORT 的 `wasmPaths` 必须给**绝对 URL**：实测 `file://` 下靠默认路径推断会报
 * `cannot determine the script source URL`。classic worker 没有 `import.meta.url`，
 * 所以用 `self.location.href` 绝对化。
 */
export const OCR_MODEL_BASE = import.meta.env.DEV ? '/ocr/' : new URL('../ocr/', self.location.href).href
export const OCR_ORT_BASE = import.meta.env.DEV ? '/ocr-ort/' : new URL('../ocr-ort/', self.location.href).href

/** gutenye 的 `Ocr.create` 要的三个地址（都进 `OCR_REV` 覆盖的文件集） */
export const OCR_MODEL_PATHS = {
  detectionPath: `${OCR_MODEL_BASE}det.onnx`,
  recognitionPath: `${OCR_MODEL_BASE}rec.onnx`,
  dictionaryPath: `${OCR_MODEL_BASE}dict.txt`,
} as const
