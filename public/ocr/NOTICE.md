# OCR model files

- `det.onnx`, `rec.onnx`, `dict.txt` — PP-OCRv6 **small** text detection / recognition
  models (Apache-2.0), published by the PaddleOCR project and converted to ONNX by the
  model publisher. They ship with the app as plain files (`dist/ocr/`), not embedded in
  the bundle.
- `OCR_REV` is derived from these files plus the pipeline constants; after replacing any
  of them run `pnpm gen:ocr-rev` and commit `src/core/ocr/rev.generated.ts`.
