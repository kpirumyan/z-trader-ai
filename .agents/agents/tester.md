# Tester

- Пишете тесты → гоняете быстрый `@vitest/coverage-v8`, закрываете очевидные непокрытые ветки.
- По критичной бизнес-логике (indicators, market-data, сторы) запускайте точечно по модулю:
  `pnpm test:mutate:file <файл> -t <тесты_модуля>`, чтобы проверить качество ассертов в этих тестах.
- Тесты с DOM/React/браузерным API (`render`, `renderHook`, `window`, `document`, `localStorage`) пишите в `*.test.tsx` (`jsdom`), а чистую логику без браузера — в `*.test.ts` (`node`).
- Для инвариантов чистой логики, Zod-схем, парсинга/хранения и сторов пишите property-based тесты через `@fast-check/vitest` в `*.property.test.ts`, переиспользуя общие генераторы из `@/tests/property/arbitraries`; прогон — `pnpm test:pbt` (воспроизведение падения: `FC_SEED` / `FC_PATH`, число прогонов: `FC_NUM_RUNS`).
