# Excel Export and Windows Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Export complete, traceable five-sheet Excel workbooks and ship a verified Windows installer with privacy and troubleshooting documentation.

**Architecture:** A pure workbook builder converts normalized search, analysis, and trending records into five typed worksheets; Electron owns save dialogs and export history. Release packaging uses a signed-ready NSIS configuration and automated smoke tests against the packaged application.

**Tech Stack:** ExcelJS, Electron, React, TypeScript, Vitest, Playwright, electron-builder, NSIS

## Global Constraints

- Export `.xlsx` without requiring Microsoft Excel.
- Support current-filter results and selected-only results.
- Workbook sheets are `搜索结果`, `视频拆解`, `搜索条件`, `热门话题`, and `热门视频`.
- Numeric cells are numeric, dates are dates, and provenance links are clickable.
- Missing data stays blank and is never converted to zero or an estimate.
- Windows 10 and Windows 11 installation, startup, upgrade, and uninstall must be tested.
- Logs must never contain passwords, cookies, session tokens, prompt text, or temporary media content.

---

## File Structure

- `electron/export/workbook-builder.ts`: pure workbook construction.
- `electron/export/export-service.ts`: save dialog, atomic write, collision handling, and history.
- `electron/ipc/export-ipc.ts`: typed export operations.
- `src/features/export/ExportDialog.tsx`: scope and field summary.
- `src/features/export/ExportHistory.tsx`: prior export paths and counts.
- `electron/logging/redacting-logger.ts`: structured sensitive-field redaction.
- `electron-builder.yml`: Windows NSIS packaging.
- `build/installer.nsh`: uninstall data-choice page.
- `docs/user-guide.md`: first-run and normal workflow.
- `docs/privacy.md`: local-data and temporary-media behavior.
- `docs/troubleshooting.md`: login, verification, platform change, model, and Excel errors.

### Task 1: Typed five-sheet workbook builder

**Files:**
- Create: `electron/export/workbook-builder.ts`
- Test: `electron/export/workbook-builder.test.ts`
- Create: `tests/fixtures/export-records.ts`

**Interfaces:**
- Produces: `buildWorkbook(input: ExportInput): Promise<ExcelJS.Workbook>`, where `ExportInput` contains `results`, `analyses`, `searchConditions`, `scope`, and `generatedAt`.

- [ ] **Step 1: Write failing workbook structure tests**

```ts
it("creates typed sheets and clickable provenance links", async () => {
  const workbook = await buildWorkbook(exportFixture);
  expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"]);
  const results = workbook.getWorksheet("搜索结果")!;
  expect(results.getCell("I2").type).toBe(ExcelJS.ValueType.Number);
  expect(results.getCell("P2").value).toEqual({ text: "打开原视频", hyperlink: "https://example.test/video/1" });
  expect(results.getCell("J3").value).toBeNull();
});
```

- [ ] **Step 2: Run the test and verify failure**

Run: `npm test -- electron/export/workbook-builder.test.ts`

- [ ] **Step 3: Implement exact worksheet columns**

`搜索结果` columns: 主题、话题、平台、标题、作者、作者主页、发布时间、类型、粉丝、点赞、评论、收藏、分享、赞粉比、评论赞比、原视频、匹配类型、采集时间、数据完整度.

`视频拆解` columns: 视频标识、标题、摘要、受众、钩子、内容结构、识别文本、脚本、情绪、痛点、利益点、行动引导、爆点因素、可复用公式、分析完整度、模型、生成时间.

`搜索条件` columns: 搜索词、话题、平台、最大粉丝数、最小点赞数、最小赞粉比、日期范围、单平台上限、导出范围、结果数量、导出时间.

`热门话题` columns: 排名、话题、范围、平台、时间窗口、相关视频数、总互动量、趋势、热度分数、数据完整度、采集时间.

`热门视频` columns: 排名、视频标题、作者、平台、发布时间、粉丝、点赞、评论、赞粉比、热度分数、原视频、数据完整度、采集时间.

- [ ] **Step 4: Reload the serialized workbook and assert types**

Write to a temporary `.xlsx`, load it into a second `ExcelJS.Workbook`, and assert sheet names, header order, numeric types, date formats, blank values, Chinese strings, and hyperlinks.

- [ ] **Step 5: Run tests and commit**

Run: `npm test -- electron/export/workbook-builder.test.ts`

```powershell
git add electron/export/workbook-builder.ts electron/export/workbook-builder.test.ts tests/fixtures/export-records.ts
git commit -m "feat: build traceable excel workbooks"
```

### Task 2: Save workflow and export history

**Files:**
- Create: `electron/export/export-service.ts`
- Create: `electron/ipc/export-ipc.ts`
- Modify: `electron/preload.ts`
- Create: `src/features/export/ExportDialog.tsx`
- Create: `src/features/export/ExportHistory.tsx`
- Test: `electron/export/export-service.test.ts`
- Test: `src/features/export/ExportDialog.test.tsx`

**Interfaces:**
- Produces: `window.radar.export.preview(scope)`, `.save(request)`, `.listHistory()`, and `ExportResult = { status: "saved" | "cancelled"; path: string | null; recordCount: number }`.

- [ ] **Step 1: Write failing atomic-save and collision tests**

Test cancelled dialog, successful atomic rename from `.partial`, cleanup after write error, access-denied mapping to `file-in-use`, and generated fallback name `视频灵感雷达-YYYYMMDD-HHmmss.xlsx`.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- electron/export/export-service.test.ts src/features/export/ExportDialog.test.tsx`

- [ ] **Step 3: Implement scope preview and save UI**

Before opening the save dialog, show export scope, result count, analysis count, trending topic count, trending video count, the five worksheet names, and a warning when selected-only has zero selections. Record path, scope, counts, and generated time only after a successful atomic save.

- [ ] **Step 4: Verify and commit**

Run: `npm test -- electron/export src/features/export && npm run typecheck`

```powershell
git add electron/export electron/ipc/export-ipc.ts electron/preload.ts src/features/export
git commit -m "feat: add excel save and export history"
```

### Task 3: Privacy-safe logging and documentation

**Files:**
- Create: `electron/logging/redacting-logger.ts`
- Test: `electron/logging/redacting-logger.test.ts`
- Create: `docs/user-guide.md`
- Create: `docs/privacy.md`
- Create: `docs/troubleshooting.md`

**Interfaces:**
- Produces: `logger.info(event, fields)`, `.warn(event, fields)`, `.error(event, fields)` with recursive redaction.

- [ ] **Step 1: Write failing redaction tests**

Test case-insensitive keys `password`, `cookie`, `authorization`, `token`, `smsCode`, `prompt`, `transcript`, and `mediaPath`; nested objects and arrays must redact recursively before serialization.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- electron/logging/redacting-logger.test.ts`

- [ ] **Step 3: Implement redaction and route application logs through it**

Reject direct `console.log` in `electron/`, `src/connectors/`, and `src/services/` with an ESLint restriction. Logs may include event name, platform, sanitized error code, counts, duration, app version, and connector version.

- [ ] **Step 4: Write user-facing documentation**

Document first-run login, filters, search limits, pagination, links, full/basic analysis, local model storage, export scopes, logout, data deletion, manual verification, platform-update failure, file-in-use recovery, and the statement that the tool does not bypass platform controls.

- [ ] **Step 5: Verify docs and commit**

Run: `rg -n "T[B]D|T[O]DO|password=|Cookie:" docs electron src`

Expected: no placeholders or embedded secrets.

```powershell
git add electron/logging docs .eslintrc.*
git commit -m "docs: add privacy-safe operation guidance"
```

### Task 4: Windows packaging and packaged smoke tests

**Files:**
- Create: `electron-builder.yml`
- Create: `build/installer.nsh`
- Modify: `package.json`
- Create: `e2e/packaged-app.spec.ts`
- Create: `scripts/verify-package.mjs`

**Interfaces:**
- Produces: `npm run package:win`, unpacked test build, and NSIS installer artifact.

- [ ] **Step 1: Add a failing packaged-app smoke test**

Launch the unpacked executable with isolated user data and mock connectors. Assert the app opens, database survives restart, mock search renders cards, a fixture analysis opens, and Excel export produces a reloadable workbook.

- [ ] **Step 2: Configure signed-ready NSIS packaging**

Set an explicit app ID, product name `视频灵感雷达`, x64 Windows target, per-user install, upgradeable application data, and uninstall page choices `保留本地数据与模型` and `删除本地数据与模型`. Keep signing environment variables optional for local unsigned builds and required in release CI.

- [ ] **Step 3: Build and run packaged tests**

Run:

```powershell
npm run package:win
npm run test:packaged
```

Expected: installer and unpacked app are produced; packaged smoke test exits 0.

- [ ] **Step 4: Test Windows install lifecycle manually**

On clean Windows 10 and Windows 11 test accounts: install, launch, log in with test accounts, search limit 3, restart, upgrade over the prior build, export, uninstall while retaining data, reinstall and verify history, then uninstall and delete data.

- [ ] **Step 5: Commit packaging**

```powershell
git add electron-builder.yml build package.json package-lock.json e2e/packaged-app.spec.ts scripts/verify-package.mjs
git commit -m "build: package verified windows application"
```

### Task 5: Full acceptance and release record

**Files:**
- Create: `docs/verification/2026-08-16-release-acceptance.md`

- [ ] **Step 1: Run the complete automated suite**

Run:

```powershell
npm test
npm run typecheck
npm run build
npm run test:e2e
npm run package:win
npm run test:packaged
```

Expected: every command exits 0.

- [ ] **Step 2: Verify the product acceptance matrix**

Record pass/fail for login persistence, topic search, hashtag search, combined search, every filter, 100-result responsiveness, pagination, sorting, links, deduplication, all trending scopes/windows/counts, full analysis, basic analysis, cancellation, temporary cleanup, both export scopes, five-sheet Chinese workbook content, clickable links, network interruption, login expiry, verification pause, model unavailable, and file-in-use recovery.

- [ ] **Step 3: Verify repository cleanliness and artifact hashes**

Run `git status --short` and calculate SHA-256 for the installer and unpacked executable. Record version, commit, hashes, Windows test versions, and test date in the acceptance document.

- [ ] **Step 4: Commit the release record**

```powershell
git add docs/verification/2026-08-16-release-acceptance.md
git commit -m "docs: record windows release acceptance"
```

## Phase Acceptance

The release is complete only when the automated suite passes, the Windows 10/11 matrix is recorded, uninstall data choices work, the exported workbook reopens correctly, and no secrets or temporary media remain in logs or application storage.
