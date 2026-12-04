# План реализации универсального тест-ревью и памяти тестирования (`z-trader-ai`)

План объединяет двухконтурный цикл тестирования («Тестер ↔ Тест-Аудитор» + Context Vault + Langfuse) с реальной архитектурой `z-trader-ai`:

- строгий чёрный ящик модулей ([ADR-0001](docs/adr/0001-modular-architecture.md)),
- универсальный охват **всех 5 типов тестов проекта**, а не только модулей,
- хранение инструкций и памяти в Git и разделение сбора фактов vs оценки в Langfuse ([ADR-0015](docs/adr/0015-langfuse-v4-agent-flywheel-and-tool-error-semantics.md)),
- гибридное выполнение (TS-скрипты для воронки проверок и фактов + независимые сабагенты Antigravity, с поддержкой параллельной работы по разным областям).

## Согласованные решения

| Вопрос                  | Принятое решение                                                                                                                                                                                                                                                                    |
| :---------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Этапность               | Единая архитектура из 3 фаз, внедрение по очереди: **Фаза 1 (Ядро)** → **Фаза 2 (Память и Куратор)** → **Фаза 3 (Langfuse-эксперименты)**                                                                                                                                           |
| Охват (универсальность) | **Все 5 областей проекта:** `modules`, `shared`, `composition`, `e2e` (Playwright) и `tooling` (`scripts/`, `.agents/`). С поддержкой параллельного запуска нескольких Тестеров по разным областям                                                                                  |
| Оркестрация             | **Гибрид:** TS-скрипты в `.agents/test-review/` (0 токенов) + независимые сабагенты Antigravity (`tester`, `test-auditor`, `test-curator`) через скилл `test-review`                                                                                                                |
| Режимы и границы        | Два режима: **«Контракт»** (до кода) и **«Закалка»** (после кода / аудит существующих тестов). Для `modules` и `shared` — строго чёрный ящик (`index.ts`)                                                                                                                           |
| Воронка и Stryker       | Статика → прогон + покрытие (`vitest --coverage` или `playwright test` для `e2e`) → точечный Stryker для логики/схем (`modules/*/model`, `schema.ts`, `shared/`, `scripts/`, `.agents/` без тестов/UI/Canvas/`e2e`) → LLM-Аудитор. Лимит **3 прохода** + ранняя остановка           |
| Хранение памяти         | Активные правила `.agents/memory/testing/*.md` и staging-буфер `.agents/memory/staging/` хранятся **в Git**; папка `staging/` исключена из `agentsHash` в [versioning.ts](.agents/tracing/versioning.ts). Архив плоский (`archive/*.json`) с полем `status: "curated" \| "expired"` |
| Подбор правил Vault     | Расширяемый без правок кода: авто-сигналы из пути/импортов (`pkg:*`, `layer:*`, `test_kind:*`) + декларативные `match_signals` внутри самих `.md`-правил + универсальные правила                                                                                                    |
| Интеграция с Langfuse   | Строго по [ADR-0015](docs/adr/0015-langfuse-v4-agent-flywheel-and-tool-error-semantics.md): промпты в Git, сырые метрики тест-ревью в `metadata` через `Stop`-хук → оценки считает Code Evaluator в Langfuse                                                                        |
| Куратор памяти          | **Ручной запуск** по команде (с авто-подсказкой при накоплении буфера) + **Supervised Mode** (перевод правил в `active` только после одобрения человека)                                                                                                                            |
| Документирование        | Новый ADR (`ADR-0017`) фиксирует универсальный контур тест-ревью, схему `.agents/memory/` и расширение `.agents/tracing/`                                                                                                                                                           |

## Общая схема универсального цикла

```mermaid
flowchart TD
    Start["Запуск через скилл test-review (1 или несколько областей параллельно)"] --> Scope["TS-скрипт: определение типа области (module / shared / composition / e2e / tooling)"]
    Scope --> Mode{"Режим работы?"}

    Mode -- "Контракт (до кода)" --> Pack1["Сбор контекста: BDD + публичный контракт + правила Vault (5-7 под задачу)"]
    Pack1 --> Tester1["Сабагент Tester пишет black-box / E2E тесты (Red)"]
    Tester1 --> Audit1["Статика + сабагент Test-Auditor (BDD и антипаттерны)"]
    Audit1 --> Stop1{"Есть замечания и < 3 проходов?"}
    Stop1 -- "Да" --> Tester1
    Stop1 -- "Нет" --> Coder["Передача Кодеру для реализации"]

    Mode -- "Закалка (после кода)" --> Funnel["TS-скрипт в изолированной папке runId: статика -> Vitest/Playwright -> Stryker (если логика)"]
    Funnel --> StaticFail{"Упала статика?"}
    StaticFail -- "Да (0 токенов)" --> Tester2["Сабагент Tester чинит ошибки"]
    StaticFail -- "Нет" --> Audit2["Сабагент Test-Auditor: чеклист типа теста + отсев шума Stryker"]
    Audit2 --> Stop2{"Есть реальные пробелы, есть прогресс и < 3 проходов?"}
    Stop2 -- "Да" --> Tester2
    Tester2 --> Funnel
    Stop2 -- "Нет" --> Record["TS-скрипт: запись фактов в staging/pending/*.json + сводка для Langfuse"]
    Record --> Escalate["Выжившее после лимита -> на решение человеку"]
```

## Фаза 1 — Универсальное ядро тест-ревью (MVP)

**Цель фазы:** получить рабочий цикл «Тестер ↔ Воронка проверок ↔ Тест-Аудитор» для любой тестовой области проекта (`modules`, `shared`, `composition`, `e2e`, `tooling`), включая параллельные запуски по разным областям.

### 1.1. Подготовка базовых конфигов

- [eslint.config.mjs](eslint.config.mjs): добавить `"vitest/no-focused-tests": "error"` (запрет `.only` наравне с `.skip`).
- [vitest.config.mts](vitest.config.mts):
  - добавить `"json"` к `coverage.reporter` (генерация детального `coverage-final.json` для разбора непокрытых веток);
  - включить `unstubGlobals: true` (после проверки прохождения всех текущих тестов);
  - добавить `.agents/test-review/tests/**/*.test.ts` в проект `node`.
- [stryker.config.json](stryker.config.json) и [tsconfig.stryker.json](tsconfig.stryker.json):
  - добавить `"json"` в `reporters` и `jsonReporter`;
  - включить в область проверки и `tsconfig.stryker.json` логику `scripts/**/*.ts` (кроме `scripts/tests/**`) и `.agents/` (`tracing/`, `evals/`, `test-review/`, `skills/adr/scripts/`, кроме тестов и фикстур), убрав лишние запреты из `ignorePatterns`.

### 1.2. Детерминированный TS-скрипт воронки (`.agents/test-review/`)

> Все TS-файлы, комментарии и JSON-поля пишутся на английском (`english-code/only-english`).

- `.agents/test-review/types.ts` и `.agents/test-review/schema.ts` — типы и Zod-схемы входной цели, отчёта воронки (`FunnelReport`), вердикта Аудитора (`AuditorVerdict` с закрытым enum `errorCategory`) и сводки цикла (`TestReviewSummary`).
- `.agents/test-review/scope.ts` — универсальный определитель области (`--target <путь или имя>`):
  - распознаёт тип цели: `module` (`src/modules/<name>`), `shared` (`src/shared/<segment>`), `composition` (`src/composition`), `e2e` (`tests/e2e` или конкретный `.spec.ts`), `tooling` (`scripts/` или `.agents/<area>`);
  - находит тестовые файлы цели и определяет, нужен ли для неё Stryker (`model/`, `schema.ts`, `shared/`, `scripts/`, логика `.agents/`) или только покрытие/Playwright (`ui/*.tsx`, `use-chart.ts`, `composition`, `e2e`).
- `.agents/test-review/coverage-parser.ts` — парсер `coverage-final.json` (процент веток и список непокрытых веток `file`, `line`, `type`).
- `.agents/test-review/stryker-parser.ts` — парсер `mutation.json` (`mutationScore` и только статусы `Survived` / `NoCoverage`).
- `.agents/test-review/playwright-parser.ts` — лёгкий парсер JSON-результата `playwright test --reporter=json` (пройденные/упавшие сценарии и ошибки локаторов без лишнего лога).
- `.agents/test-review/collect.ts` — CLI (`pnpm test:review:collect --target <target> --mode <contract|harden> [--files ...] [--run-id <id>] [--skip-stryker]`):
  - **изоляция для параллельной работы:** каждый запуск пишет временные отчёты (`coverage`, `mutation.json`, инкрементальный кэш/копию отчёта) в отдельную папку `reports/test-review/<runId>/` (в `.gitignore`), поэтому два параллельных Тестера/Аудитора не затирают данные друг друга;
  - **Уровень 1 (Статика):** `tsc --noEmit`, `eslint` по целевым файлам, `depcruise`, `knip`. При падении — мгновенный возврат JSON без LLM;
  - **Уровень 2 (Прогон + покрытие):** для Vitest-целей — `vitest run --coverage` с индивидуальным `--coverage.reportsDirectory`; для `e2e` — `playwright test <spec>`;
  - **Уровень 3 (Мутации):** для логических целей — точечный `stryker run --incremental -m <files>` с записью JSON-отчёта в папку запуска.
- `.agents/test-review/tests/*.test.ts` — unit-тесты на определитель областей, парсеры coverage/Stryker/Playwright и изоляцию папок `runId`.
- [package.json](package.json) — добавить `"test:review:collect": "node .agents/test-review/collect.ts"`.

### 1.3. Роли сабагентов и проектный скилл

- Расширить [.agents/agents/tester.md](.agents/agents/tester.md):
  - протокол для режимов «Контракт» и «Закалка»;
  - специфика по типам тестов: `*.test.ts` (`node`), `*.test.tsx` (`jsdom`), `*.property.test.ts` (`fast-check` только при наличии инвариантов), `tests/e2e/*.spec.ts` (по стандартам `playwright-best-practices`);
  - обязательная локальная самопроверка перед сдачей Аудитору.
- Создать `.agents/agents/test-auditor.md`:
  - единая базовая рубрика (соответствие требованиям, антипаттерны из скилла `tdd`: дублирование формул, мок-против-мока, проверка констант) + адаптивные проверки под тип цели (чёрный ящик ADR-0001 для модулей, устойчивые локаторы и отсутствие `waitForTimeout` для E2E, качество генераторов для PBT);
  - отсев эквивалентных/шумовых мутантов Stryker;
  - строгий JSON-выход (`AuditorVerdict`).
- Создать `.agents/skills/test-review/SKILL.md`:
  - сценарий для оркестратора: как разбивать большую задачу на **независимые параллельные области** (отдельный Тестер + отдельный Аудитор на каждую область), запускать `test:review:collect` с уникальным `--run-id`, держать стоп-кран (макс. 3 прохода + ранняя остановка) и выносить остаток человеку.

### 1.4. Фиксация архитектуры в ADR

- Создать `docs/adr/0017-test-review-loop-and-testing-memory.md` (через `pnpm adr`).

### 1.5. Проверка Фазы 1 (Definition of Done)

- `pnpm check:fast` полностью зелёный.
- Проведены пилотные прогоны в режиме «Закалка» на разных типах целей (например, модуль логики, `tests/e2e/` и скрипт в `.agents/`), включая проверку параллельного запуска двух областей без конфликта отчётов.

## Фаза 2 — Память ошибок (Staging-буфер, Context Vault и Куратор)

**Цель фазы:** накапливать подтверждённые ошибки тестирования в едином формате и превращать системные паттерны в конфиги или саморасширяемые правила с динамическим подбором без хардкода тегов.

### 2.1. Структура `.agents/memory/` и защита `agentsHash`

```text
.agents/memory/
├── testing/                      # Активный Context Vault (в Git, входит в agentsHash)
│   ├── _candidates/              # Правила-кандидаты от Куратора (не читаются Тестером)
│   └── <rule-id>.md              # Активные правила (status: active | deprecated)
└── staging/                      # Сырой буфер инцидентов (в Git, ИСКЛЮЧЁН из agentsHash)
    ├── pending/                  # YYYYMMDD-HHMMSS_<target>_<shortId>.json (status: "pending")
    └── archive/                  # Плоская папка: YYYYMMDD-HHMMSS_<target>_<shortId>.json
                                  # Единый формат + status: "curated" | "expired"
```

- Обновить [.agents/tracing/versioning.ts](.agents/tracing/versioning.ts): исключить `.agents/memory/staging` и `_candidates` из расчёта `agentsHash`, добавить тест.

### 2.2. Саморасширяемый подбор правил Vault (`.agents/test-review/vault.ts`)

Вместо жёсткого списка тегов в коде используется **комбинация динамических сигналов и декларативных правил**:

1. **Динамический экстрактор контекста цели (0 токенов):**
   - автоматически определяет слой (`layer:module`, `layer:shared`, `layer:composition`, `layer:e2e`, `layer:tooling`) и тип тестов (`test_kind:unit`, `test_kind:dom`, `test_kind:pbt`, `test_kind:e2e`);
   - автоматически парсит реальные `import` целевых файлов и тестов, превращая любой используемый пакет или модуль в сигнал (`pkg:zustand`, `pkg:zod`, `pkg:@playwright/test`, `pkg:<будущая_библиотека>`) без необходимости обновлять TS-код.
2. **Декларативные `match_signals` внутри `.md`-файлов Vault:**
   - каждое правило в `.agents/memory/testing/*.md` само задаёт условия включения: `test_kinds`, `paths` (glob), `imports` (имена пакетов/модулей), `code_patterns` (regex/строки в коде) или `always: true` для универсальных правил;
   - Куратор, создавая правило под любую будущую библиотеку или тип тестов, сам прописывает новые теги и `match_signals` в шапке `.md`-файла — код загрузчика менять не нужно.
3. **Token Budget Cap на одного Тестера:**
   - для **каждого** запуска Тестера под его конкретную задачу выбираются до **5–7 активных правил** (~600–800 токенов);
   - ранжирование: `always` / точное совпадение `imports` и `code_patterns` → `paths`/`test_kinds` → `severity` → `last_seen`.

### 2.3. Запись инцидентов в Staging-буфер (`.agents/test-review/staging.ts`)

- Единая Zod-схема для записей `pending/` и `archive/` с полем `status: "pending" | "curated" | "expired"`, а также `resolvedAt` и `curatedAction` (при разборе).
- 85% полей собирает TS-код (`targetScope`, `targetPath`, `testKind`, `detectedSignals`, `toolEvidence`, реальный `fixDiff`, `injectedRuleIds`, `langfuseTraceId`); от Аудитора — только `errorCategory` и краткий `auditorDiagnosis`.
- Пишутся только `outcome: "resolved"` (поймано и доказанно исправлено на следующей итерации) и `outcome: "escalated"` (упёрлось в лимит 3 проходов).
- Потокобезопасность: каждый запуск пишет отдельный файл с уникальным суффиксом, поэтому параллельные Тестеры не конфликтуют.
- Авто-подсказка в конце отчёта при накоплении **≥ 3 разных целей** с одной категорией или **≥ 10 записей** в `pending/`.

### 2.4. Кластеризатор и агент-Куратор (`pnpm test:review:curate`)

- TS-скрипт `.agents/test-review/curate.ts`:
  - группирует `pending/*.json` по `errorCategory` + пересечение сигналов (`testKind` / `imports` / `tags`), выделяя корзины с порогом **≥ 2–3 разных файла/области** или `critical: true`;
  - отмечает случаи, где правило уже было в `injectedRuleIds`, но ошибка повторилась;
  - переводит обработанные файлы в `archive/` со `status: "curated"` (и `curatedAction`), а единичные записи старше 30 дней — в ту же папку `archive/` со `status: "expired"`.
- Роль `.agents/agents/test-curator.md` (ручной запуск + **Supervised Mode**):
  - **Лестница эскалации:** конфиг (`eslint` / `vitest` / `playwright` / `depcruise`) → системный промпт (`tester.md` / `test-auditor.md`) → новое правило-кандидат в `_candidates/<id>.md`;
  - проверка дубликатов, конфликтов и квоты (макс. 5 активных правил на один основной тег/область);
  - активация только после одобрения человека.

### 2.5. Проверка Фазы 2 (Definition of Done)

- Unit-тесты на динамический экстрактор, `match_signals`, единую схему `staging` (`pending`/`curated`/`expired`) и исключение `staging/` из `versioning.ts`.
- `pnpm check:fast` зелёный; проверен ручной прогон `curate`.

## Фаза 3 — Доказательный контур в Langfuse

**Цель фазы:** сделать качество тест-ревью и эффективность правил измеримыми в Langfuse строго по [ADR-0015](docs/adr/0015-langfuse-v4-agent-flywheel-and-tool-error-semantics.md).

### 3.1. Проброс `testReviewSummary` в трейсы (`.agents/tracing/`)

- Финализатор цикла тест-ревью выводит маркер `TEST_REVIEW_SUMMARY_JSON` с фактами прогона (`target`, `testKind`, `mode`, `branchCoverage`, `mutationScore`, `iterations`, `firstPassSuccess`, `escalatedCount`, `injectedRuleIds`).
- Парсер `.agents/tracing/parser/turn-builder.ts` кладёт их в `metadata.testReviewSummary` спана `agent-turn` (без прямых вызовов Scores API).

### 3.2. Code Evaluator `test-review-signals` в Langfuse (`.agents/evals/`)

- Эталонный скрипт `.agents/evals/test-review-signals.ts` + unit-тесты:
  - считает `test_review_branch_coverage`, `test_review_mutation_score`, `test_review_iterations`, `test_review_first_pass`, `test_review_escalated` (только если в `metadata` есть `testReviewSummary`).

### 3.3. Golden Dataset, валидация кандидатов и сборка мусора (Ablation)

- Golden Dataset в Langfuse из реальных кейсов разных типов (модули, `shared`, `e2e`, `tooling`).
- Использование [experiment-exporter.ts](.agents/tracing/exporters/experiment-exporter.ts) (`pnpm eval:experiment`) для проверки кандидатов из `_candidates/` перед переводом в `active` и периодической проверки старых правил на полезность (перевод ненужных в `deprecated`).

### 3.4. Проверка Фазы 3 (Definition of Done)

- Unit-тесты парсера `testReviewSummary` и `test-review-signals.ts` проходят в `pnpm check:fast`.
- В Langfuse видны трейсы с `metadata.testReviewSummary` и вычисленные Scores.
- Проведён первый эксперимент валидации правила через `pnpm eval:experiment`.
